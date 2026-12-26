/*
 * The store's filesystem and how it gets mounted: worker/js/opfsfs.js (OPFS
 * through sync access handles, linked into the wasm) and worker/web/store.js
 * (the migration from IndexedDB, the fallback, the one-tab rule).
 *
 * Node has no OPFS, so test/fake-opfs.mjs stands in for it -- promises for
 * everything about names, synchronous handles, one handle per file, and a
 * `crash()` that keeps only what was flushed. Each "session" below is a fresh
 * wasm instance over the same fake, which is what a reload is; SQLite is the
 * real one, through the sqlite3 Tcl package, so a store that survives here
 * survived SQLite's own use of the filesystem (WAL, -shm mapped, xSync).
 *
 * The old store (IDBFS) is a stand-in too: `legacy` is store.js's seam for
 * it, and here it mounts a MEMFS tree holding what an IDBFS mount would
 * have read back. Further down the real one runs as well: Emscripten's IDBFS
 * over test/fake-indexeddb.mjs, a store seeded through it as an old build
 * would have, moved, and left behind by deletes that are blocked or fail
 * (tools/bench-store.mjs drives the same path in Chromium).
 */
import { openStore, idbfsLegacy, StoreBusyError, LOCK, COPY_CHUNK } from '../web/store.js';
import { FakeLocks, FakeOPFS } from './fake-opfs.mjs';
import { FakeIndexedDB } from './fake-indexeddb.mjs';
// The build under test: build/, or TACKY_BUILD's (`make coverage` links its own).
const BUILD = new URL(process.env.TACKY_BUILD ? `file://${process.env.TACKY_BUILD.replace(/\/?$/, '/')}` : '../build/', import.meta.url);
const { default: createBoot } = await import(new URL('tclboot.mjs', BUILD).href);

let failures = 0;
const check = (name, ok, detail = '') => {
    console.log(`${ok ? ' ok ' : 'FAIL'}  ${name}${detail ? ` -- ${detail}` : ''}`);
    if (!ok) failures++;
};
const quiet = { warn: () => {}, error: () => {}, log: () => {} };
const SyncHandle = function FileSystemSyncAccessHandle() {};

/* One wasm instance with an interpreter, as a worker has. */
async function session() {
    const log = [];
    globalThis.bootReport = (line) => log.push(line);
    const Module = await createBoot({
        locateFile: (file) => new URL(file, BUILD).pathname,
    });
    if (Module.ccall('boot_init', 'number', [], []) !== 0) throw new Error(log.at(-1));
    Module.tcl = async (script) => {
        globalThis.bootReport = (line) => log.push(line);
        await Module.ccall('boot_eval', 'number', ['string'], [script], { async: true });
        return log.at(-1);
    };
    return Module;
}

const env = (fake, extra = {}) => ({
    navigator: { storage: fake.storage, locks: extra.locks },
    FileSystemSyncAccessHandle: SyncHandle,
    legacy: extra.legacy ?? noLegacy,
    log: quiet,
    lockWaitMs: extra.lockWaitMs ?? 200,
    handlesWaitMs: extra.handlesWaitMs,
});
const noLegacy = { available: () => false, exists: async () => false, mount: async () => { throw new Error('none'); }, drop: async () => {} };

const bytes = (n, seed) => {
    const b = new Uint8Array(n);
    let x = seed;
    for (let i = 0; i < n; i++) {
        x = (Math.imul(x, 1103515245) + 12345) >>> 0;
        b[i] = x >>> 24;
    }
    return b;
};
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const errno = (f) => {
    try {
        f();
        return 0;
    } catch (e) {
        return e.errno ?? String(e);
    }
};
const ENOENT = 44, ENOTEMPTY = 55;

// ---------------------------------------------------------------------------
console.log('  the filesystem:');
const fake = new FakeOPFS();
const locks = new FakeLocks();
let M = await session();
let store = await openStore(M, env(fake, { locks }));
check('a browser with OPFS gets the OPFS store', store.kind === 'opfs', JSON.stringify(store));
check('and a marker saying there was nothing to move', store.marker?.from === 'none', JSON.stringify(store.marker));
check('the three directories are there', ['config', 'data', 'cache'].every((d) => M.FS.isDir(M.FS.stat(`/store/${d}`).mode)));

const FS = M.FS;
const big = bytes(300_000, 1);
FS.writeFile('/store/data/a.txt', 'hello, store');
FS.mkdir('/store/data/sub');
FS.writeFile('/store/data/sub/big.bin', big);
check('a file reads back', FS.readFile('/store/data/a.txt', { encoding: 'utf8' }) === 'hello, store');
check('a large file reads back byte for byte', same(FS.readFile('/store/data/sub/big.bin'), big));
check('its size is its size', FS.stat('/store/data/sub/big.bin').size === big.length);
{
    const s = FS.open('/store/data/sub/big.bin', 'r+');
    FS.write(s, new Uint8Array([1, 2, 3]), 0, 3, 299_998); // past the end by one
    FS.close(s);
    const back = FS.readFile('/store/data/sub/big.bin');
    check('a write across the end extends the file', back.length === 300_001 && back[300_000] === 3 && back[299_998] === 1);
    FS.truncate('/store/data/sub/big.bin', 1000);
    check('truncate shortens it', FS.stat('/store/data/sub/big.bin').size === 1000 && same(FS.readFile('/store/data/sub/big.bin'), big.subarray(0, 1000)));
}
FS.writeFile('/store/data/b.txt', 'b');
FS.rename('/store/data/a.txt', '/store/data/sub/a2.txt');
check('rename moves a file between directories', FS.readFile('/store/data/sub/a2.txt', { encoding: 'utf8' }) === 'hello, store' && errno(() => FS.stat('/store/data/a.txt')) === ENOENT);
FS.rename('/store/data/b.txt', '/store/data/sub/a2.txt');
check('rename over a file replaces it', FS.readFile('/store/data/sub/a2.txt', { encoding: 'utf8' }) === 'b' && errno(() => FS.stat('/store/data/b.txt')) === ENOENT);
check('readdir lists what is there', JSON.stringify(FS.readdir('/store/data/sub').sort()) === JSON.stringify(['.', '..', 'a2.txt', 'big.bin']));
check('rmdir refuses a directory with files in it', errno(() => FS.rmdir('/store/data/sub')) === ENOTEMPTY);
{
    FS.writeFile('/store/cache/gone', 'still readable');
    const s = FS.open('/store/cache/gone', 'r');
    FS.unlink('/store/cache/gone');
    const buf = new Uint8Array(14);
    FS.read(s, buf, 0, 14, 0);
    check('an unlinked file stays readable while it is open', new TextDecoder().decode(buf) === 'still readable');
    const pool = FS.lookupPath('/store').node.mount.opts.pool;
    const free = pool.free.length;
    FS.close(s);
    check('and its slot is freed at the close', pool.free.length === free + 1 && errno(() => FS.stat('/store/cache/gone')) === ENOENT);
}

console.log('\n  SQLite on it:');
const flushesBefore = fake.flushes;
let out = await M.tcl(`
    package require sqlite3
    sqlite3 db /store/data/t.db
    db eval {PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL}
    db eval {CREATE TABLE m (id INTEGER PRIMARY KEY, body TEXT)}
    for {set t 0} {$t < 20} {incr t} {
        db transaction { for {set i 0} {$i < 100} {incr i} { db eval {INSERT INTO m (body) VALUES (hex(randomblob(200)))} } }
    }
    list [db onecolumn {PRAGMA journal_mode}] [db onecolumn {SELECT count(*) FROM m}] [file exists /store/data/t.db-wal] [file exists /store/data/t.db-shm]
`);
check('a WAL database is written, its -wal and -shm beside it', out === 'ok wal 2000 1 1', out);
check('each commit\'s fsync flushed the handle (xSync is flush())', fake.flushes - flushesBefore >= 20, `${fake.flushes - flushesBefore} flushes for 20 commits`);
{
    let synced = null;
    M.FS.syncfs(false, (err) => (synced = err));
    await new Promise((r) => setTimeout(r, 10));
    check('FS.syncfs (the persistence pass) succeeds', synced === null, String(synced));
}
// Committed after the last pass, then the power goes: the commit's own
// fsync is all that can have kept it.
out = await M.tcl(`db eval {INSERT INTO m (body) VALUES ('after the last pass')}; db onecolumn {SELECT count(*) FROM m}`);
check('one more commit', out === 'ok 2001', out);
fake.crash();
locks.release(LOCK);

// ---------------------------------------------------------------------------
console.log('\n  after a crash, a new session:');
M = await session();
store = await openStore(M, env(fake, { locks }));
check('the store mounts again, from its marker', store.kind === 'opfs' && store.marker?.from === 'none', JSON.stringify(store));
check('the files are where they were', M.FS.readFile('/store/data/sub/a2.txt', { encoding: 'utf8' }) === 'b' && same(M.FS.readFile('/store/data/sub/big.bin'), big.subarray(0, 1000)));
out = await M.tcl(`
    package require sqlite3
    sqlite3 db /store/data/t.db
    list [db onecolumn {PRAGMA integrity_check}] [db onecolumn {SELECT count(*) FROM m}] [db onecolumn {SELECT count(*) FROM m WHERE body = 'after the last pass'}]
`);
check('the database is whole and has every committed row', out === 'ok ok 2001 1', out);
await M.tcl('db close');

// The one-tab rule, against the session above that still holds the store.
console.log('\n  a second tab:');
{
    const other = await session();
    const err = await openStore(other, env(fake, { locks })).catch((e) => e);
    check('is refused while the first holds the store\'s lock', err instanceof StoreBusyError && err.code === 'store-busy', String(err));
    const err2 = await openStore(await session(), env(fake, {})).catch((e) => e);
    check('and by the sync handles themselves where there is no lock manager', err2 instanceof StoreBusyError, String(err2));
}
{
    // A reload: the old page's worker lets go while the new one waits.
    const next = await session();
    const pending = openStore(next, env(fake, { locks, lockWaitMs: 2000 }));
    await new Promise((r) => setTimeout(r, 50));
    fake.closeAll();
    locks.release(LOCK);
    const got = await pending.catch((e) => e);
    check('a reload waits for the page it replaces, then opens', got?.kind === 'opfs', String(got?.message ?? JSON.stringify(got)));
    M = next;
}
{
    // The gone page's lock is free before its files are: as a browser ends a worker.
    const next = await session();
    locks.release(LOCK);
    const pending = openStore(next, env(fake, { locks })).catch((e) => e);
    await new Promise((r) => setTimeout(r, 300));
    fake.closeAll();
    const got = await pending;
    check('files a gone page still holds are waited for', got?.kind === 'opfs', String(got?.message ?? JSON.stringify(got)));
    M = next;

    // One file held, the others slow to open: what a try opened after it
    // had failed must not refuse the next one.
    const third = await session();
    locks.release(LOCK);
    const files = [...fake.dir('anotherim-store').children.values()].filter((f) => f.handle);
    for (const f of files.slice(1)) f.handle.close();
    const [held] = [...fake.dir('anotherim-store').children].find(([, f]) => f === files[0]);
    fake.opening = (name) => (name === held ? null : new Promise((r) => setTimeout(r, 30)));
    setTimeout(() => files[0].handle.close(), 300);
    const parted = await openStore(third, env(fake, { locks })).catch((e) => e);
    fake.opening = null;
    check('a try that half opened them leaves none in the way of the next', parted?.kind === 'opfs', String(parted?.message ?? JSON.stringify(parted)));
    M = third;

    locks.release(LOCK);
    const t0 = Date.now();
    const never = await openStore(await session(), env(fake, { locks, handlesWaitMs: 200 })).catch((e) => e);
    check('files never let go are another tab\'s, said after the wait', never instanceof StoreBusyError && Date.now() - t0 >= 200, String(never));
    const t1 = Date.now();
    const alone = await openStore(await session(), env(fake, {})).catch((e) => e);
    check('and at once where there is no lock to tell by', alone instanceof StoreBusyError && Date.now() - t1 < 1000, `${Date.now() - t1} ms, ${alone}`);
}

// ---------------------------------------------------------------------------
console.log('\n  the headers:');
{
    const pool = M.FS.lookupPath('/store').node.mount.opts.pool;
    const OPFSFS = M.OPFSFS;
    M.FS.writeFile('/store/data/old', 'old');
    M.FS.writeFile('/store/data/new', 'new');
    OPFSFS.flushAll(pool);
    // The rename that replaces a file, cut between its two writes: the
    // moved file's new header is down, the replaced one not yet freed.
    const free = OPFSFS.freeSlot;
    OPFSFS.freeSlot = () => {
        throw new Error('the power went');
    };
    try {
        M.FS.rename('/store/data/new', '/store/data/old');
    } catch {
        // expected
    }
    OPFSFS.freeSlot = free;
    OPFSFS.flushAll(pool);
    // And a header damaged in place: one byte of a slot's name changed.
    M.FS.writeFile('/store/cache/torn', 'keep my bytes');
    OPFSFS.flushAll(pool);
    const tornSlot = M.FS.lookupPath('/store/cache/torn').node.slot;
    // A file in a new directory, fsynced and nothing else: the directory's
    // own header has to go down with it.
    M.FS.mkdir('/store/data/fresh');
    M.FS.writeFile('/store/data/fresh/f', 'synced');
    {
        const st = M.FS.open('/store/data/fresh/f', 'r');
        st.stream_ops.fsync(st);
        M.FS.close(st);
    }
    M.FS.writeFile('/store/data/unsynced', 'never flushed');
    fake.crash();
    locks.release(LOCK);
    const f = fake.file(`anotherim-store/${tornSlot.name}`);
    f.data[44] ^= 0xff;
    f.durable = f.data.slice();

    M = await session();
    store = await openStore(M, env(fake, { locks }));
    check('a name held by two headers is the newer one\'s', M.FS.readFile('/store/data/old', { encoding: 'utf8' }) === 'new', M.FS.readdir('/store/data').join(' '));
    check('and only one entry has it', M.FS.readdir('/store/data').filter((n) => n === 'old' || n === 'new').length === 1);
    check('a file fsynced in a new directory is in that directory after a crash', M.FS.readFile('/store/data/fresh/f', { encoding: 'utf8' }) === 'synced', M.FS.readdir('/store').join(' '));
    check('and one never flushed is not there at all', errno(() => M.FS.stat('/store/data/unsynced')) === ENOENT);
    const pool2 = M.FS.lookupPath('/store').node.mount.opts.pool;
    check('a header that does not check out is left out of the tree', errno(() => M.FS.stat('/store/cache/torn')) === ENOENT);
    check('and its slot is kept aside, bytes untouched', pool2.bad.some((s) => s.id === tornSlot.id) && new TextDecoder().decode(fake.file(`anotherim-store/${tornSlot.name}`).data.subarray(4096)) === 'keep my bytes');
    for (let i = 0; i < 40; i++) M.FS.writeFile(`/store/cache/n${i}`, String(i));
    check('and never reused for a new file', ![...pool2.slots.values()].some((s) => s.id === tornSlot.id && s.kind === 1));
    await new Promise((r) => setTimeout(r, 20));
    check('the free slots are made again in the background', pool2.free.length >= M.OPFSFS.MIN_FREE, `${pool2.free.length} free`);
    fake.closeAll();
    locks.release(LOCK);
}

// ---------------------------------------------------------------------------
console.log('\n  a pool that grew:');
{
    const fake = new FakeOPFS();
    const locks = new FakeLocks();
    let M = await session();
    await openStore(M, env(fake, { locks }));
    const MIN = M.OPFSFS.MIN_FREE;
    // A burst of files (a migration's staging copies), then gone again.
    for (let i = 0; i < 150; i++) {
        M.FS.writeFile(`/store/cache/b${i}`, String(i));
        if (i % 20 === 19) await new Promise((r) => setTimeout(r, 5)); // let the refill keep up
    }
    for (let i = 0; i < 150; i++) M.FS.unlink(`/store/cache/b${i}`);
    M.FS.writeFile('/store/data/kept', 'kept');
    let pool = M.FS.lookupPath('/store').node.mount.opts.pool;
    await pool.refilling;
    M.OPFSFS.flushAll(pool);
    const grown = pool.slots.size;
    fake.closeAll();
    locks.release(LOCK);

    M = await session();
    await openStore(M, env(fake, { locks }));
    pool = M.FS.lookupPath('/store').node.mount.opts.pool;
    const live = [...pool.slots.values()].filter((s) => s.kind === 1 || s.kind === 2).length;
    const files = [...fake.dir('anotherim-store').children.keys()].filter((n) => /^s\d+$/.test(n)).length;
    check('a reopen keeps MIN_FREE spare slots, not the burst\'s (iOS: one open handle each)', grown > live + MIN + 100 && pool.slots.size === live + MIN && files === pool.slots.size, `${grown} grown, ${live} live, ${pool.slots.size} open, ${files} files`);
    check('and the store is whole', M.FS.readFile('/store/data/kept', { encoding: 'utf8' }) === 'kept' && M.FS.readdir('/store/cache').length === 2);
    M.FS.writeFile('/store/data/after', 'after');
    check('new files still take a slot', M.FS.readFile('/store/data/after', { encoding: 'utf8' }) === 'after');
    fake.closeAll();
    locks.release(LOCK);
}

// ---------------------------------------------------------------------------
console.log('\n  missing files, and what a clean reopen keeps:');
{
    const EEXIST = 20;
    M = await session();
    store = await openStore(M, env(fake, { locks }));
    const F = M.FS;
    check('opening a missing file to read is ENOENT', errno(() => F.open('/store/data/nope', 'r')) === ENOENT);
    check('so is stat, unlink and rename of one', [
        () => F.stat('/store/data/nope'),
        () => F.unlink('/store/data/nope'),
        () => F.rename('/store/data/nope', '/store/data/nope2'),
    ].every((f) => errno(f) === ENOENT));
    check('and a file in a directory that is not there', errno(() => F.writeFile('/store/data/no-dir/f', 'x')) === ENOENT);
    check('making a directory that exists is EEXIST', errno(() => F.mkdir('/store/data')) === EEXIST);
    check('a failed call leaves no file behind', errno(() => F.stat('/store/data/nope2')) === ENOENT && errno(() => F.stat('/store/data/no-dir')) === ENOENT);

    F.mkdir('/store/data/keep');
    F.writeFile('/store/data/keep/renamed-from', 'moved bytes');
    F.rename('/store/data/keep/renamed-from', '/store/data/keep/renamed-to');
    F.writeFile('/store/data/keep/deleted', 'gone soon');
    F.unlink('/store/data/keep/deleted');
    F.mkdir('/store/data/emptied');
    F.rmdir('/store/data/emptied');
    F.writeFile('/store/data/keep/shrunk', 'a long first version of this file');
    F.writeFile('/store/data/keep/shrunk', 'short');
    check('rmdir takes an empty directory', errno(() => F.stat('/store/data/emptied')) === ENOENT);
    let synced = 'pending';
    F.syncfs(false, (err) => (synced = err));
    await new Promise((r) => setTimeout(r, 10));
    check('the persistence pass succeeds', synced === null, String(synced));
    // A clean end, unlike the crashes above: the worker goes, its handles close.
    fake.closeAll();
    locks.release(LOCK);

    M = await session();
    store = await openStore(M, env(fake, { locks }));
    const G = M.FS;
    check('after a reopen a renamed file is under its new name', G.readFile('/store/data/keep/renamed-to', { encoding: 'utf8' }) === 'moved bytes');
    check('and not under its old one', errno(() => G.stat('/store/data/keep/renamed-from')) === ENOENT);
    check('a deleted file stays deleted', errno(() => G.stat('/store/data/keep/deleted')) === ENOENT);
    check('a removed directory stays removed', errno(() => G.stat('/store/data/emptied')) === ENOENT);
    check('a file rewritten shorter has only its new bytes', G.readFile('/store/data/keep/shrunk', { encoding: 'utf8' }) === 'short' && G.stat('/store/data/keep/shrunk').size === 5);
    check('the directory lists exactly what was left in it', JSON.stringify(G.readdir('/store/data/keep').sort()) === JSON.stringify(['.', '..', 'renamed-to', 'shrunk']), G.readdir('/store/data/keep').join(' '));
    // Every name in the tree holds one slot and every slot in use is a name
    // in the tree: the unlink freed its slot, the rename left no second header.
    const names = (dir) => G.readdir(dir).filter((n) => n !== '.' && n !== '..')
        .reduce((n, e) => n + 1 + (G.isDir(G.stat(`${dir}/${e}`).mode) ? names(`${dir}/${e}`) : 0), 0);
    const pool3 = G.lookupPath('/store').node.mount.opts.pool;
    const live = [...pool3.slots.values()].filter((sl) => sl.kind === M.OPFSFS.KIND_FILE || sl.kind === M.OPFSFS.KIND_DIR).length;
    check('and the slots in use are exactly the names in the tree', live === names('/store'), `${live} slots, ${names('/store')} names`);
    fake.closeAll();
    locks.release(LOCK);
}

// ---------------------------------------------------------------------------
console.log('\n  moving an IndexedDB store:');
// The old store's files, made by the real sqlite3 package in MEMFS.
const oldTree = {};
{
    const S = await session();
    await S.tcl(`
        package require sqlite3
        file mkdir /old/config /old/data /old/cache/frames
        sqlite3 a /old/config/accounts.db
        a eval {PRAGMA journal_mode = WAL}
        a eval {CREATE TABLE accounts (jid TEXT); INSERT INTO accounts VALUES ('ann@example.test')}
        a eval {CREATE TABLE chat_message (body TEXT)}
        a transaction { for {set i 0} {$i < 5000} {incr i} { a eval {INSERT INTO chat_message VALUES (hex(randomblob(100)))} } }
        a eval {PRAGMA wal_checkpoint(TRUNCATE)}
        a close
    `);
    S.FS.writeFile('/old/data/ann@example.test.aps', bytes(70_000, 7));
    S.FS.writeFile('/old/cache/frames/f1', 'frame');
    const walk = (dir, rel) => {
        for (const n of S.FS.readdir(dir)) {
            if (n === '.' || n === '..') continue;
            const st = S.FS.stat(`${dir}/${n}`);
            if (S.FS.isDir(st.mode)) {
                oldTree[`${rel}${n}/`] = null;
                walk(`${dir}/${n}`, `${rel}${n}/`);
            } else oldTree[`${rel}${n}`] = S.FS.readFile(`${dir}/${n}`);
        }
    };
    walk('/old', '');
}
/* `legacy` over a MEMFS mount holding the old tree, with its calls recorded. */
function memLegacy(Module, state) {
    return {
        available: () => true,
        exists: async () => {
            if (state.existsThrows) throw new Error('IndexedDB would not say');
            return state.exists;
        },
        mount: async (at) => {
            state.mounts++;
            Module.FS.mount(Module.MEMFS, {}, at);
            for (const [p, data] of Object.entries(state.tree)) {
                if (data === null) Module.FS.mkdir(`${at}/${p.slice(0, -1)}`);
                else Module.FS.writeFile(`${at}/${p}`, data);
            }
        },
        drop: async () => {
            state.markerAtDrop = Boolean(state.fake.file('anotherim-store/store.json'));
            state.exists = false;
            state.drops++;
        },
    };
}
{
    const fresh = new FakeOPFS();
    const state = { tree: oldTree, exists: true, mounts: 0, drops: 0, fake: fresh };
    fresh.quotaBytes = 300_000; // the database alone is more than this
    let S = await session();
    let got = await openStore(S, env(fresh, { legacy: memLegacy(S, state) }));
    check('a copy that fails keeps this session on the old store', got.kind === 'idbfs' && Boolean(got.migrationError), JSON.stringify(got));
    check('which is mounted and readable', S.FS.readFile('/store/cache/frames/f1', { encoding: 'utf8' }) === 'frame');
    check('the old store is not dropped', state.exists && state.drops === 0);
    check('no marker is written', !fresh.file('anotherim-store/store.json'));
    check('and the half-made copy is cleared', [...fresh.dir('anotherim-store').children.values()].every((f) => f.data.length === 0));
    fresh.closeAll();

    fresh.quotaBytes = null;
    S = await session();
    // Largest single read, or write into the new store, while it moves, and whole-file reads.
    let widest = 0;
    let whole = 0;
    const [read0, write0, readFile0] = [S.FS.read.bind(S.FS), S.FS.write.bind(S.FS), S.FS.readFile.bind(S.FS)];
    S.FS.read = (st, buf, off, len, pos) => ((widest = Math.max(widest, len)), read0(st, buf, off, len, pos));
    S.FS.write = (st, buf, off, len, pos, own) => (String(st.path).startsWith('/store-opfs/') && (widest = Math.max(widest, len)), write0(st, buf, off, len, pos, own));
    S.FS.readFile = (path, opts) => (whole++, readFile0(path, opts));
    got = await openStore(S, env(fresh, { legacy: memLegacy(S, state) }));
    Object.assign(S.FS, { read: read0, write: write0, readFile: readFile0 });
    check('the next start moves it', got.kind === 'opfs' && got.marker?.from === 'idbfs', JSON.stringify(got));
    const biggest = Math.max(...Object.values(oldTree).filter((d) => d !== null).map((d) => d.length));
    check('a piece at a time, never a whole file in memory (iOS tab kills)', biggest > COPY_CHUNK && widest <= COPY_CHUNK && whole === 0, `${biggest} ${widest} ${whole}`);
    check('every file of it', got.migrated?.files === Object.values(oldTree).filter((d) => d !== null).length, JSON.stringify(got.migrated));
    check('byte for byte', Object.entries(oldTree).every(([p, d]) => (d === null ? S.FS.isDir(S.FS.stat(`/store/${p}`).mode) : same(S.FS.readFile(`/store/${p}`), d))));
    out = await S.tcl(`package require sqlite3; sqlite3 a /store/config/accounts.db; list [a onecolumn {PRAGMA integrity_check}] [a onecolumn {SELECT jid FROM accounts}] [a onecolumn {SELECT count(*) FROM chat_message}]`);
    check('its database opens on the new store', out === 'ok ok ann@example.test 5000', out);
    check('the old store is dropped once, after the marker is down', state.drops === 1 && state.markerAtDrop === true, JSON.stringify(state.drops));
    await S.tcl('a close');
    fresh.closeAll();

    S = await session();
    const mounts = state.mounts;
    got = await openStore(S, env(fresh, { legacy: memLegacy(S, state) }));
    check('after that the old store is not read again', got.kind === 'opfs' && state.mounts === mounts && !got.migrated);
    fresh.closeAll();

    // A copy cut short by a closed tab: files in the pool, no marker, the
    // old store still there. It is cleared and made again, from the old one.
    await fresh.root.getDirectoryHandle('anotherim-store').then((d) => d.removeEntry('store.json'));
    state.exists = true;
    state.tree = { ...oldTree, 'cache/frames/f1': new TextEncoder().encode('frame, newer') };
    S = await session();
    got = await openStore(S, env(fresh, { legacy: memLegacy(S, state) }));
    check('an interrupted copy is made again from the old store', got.kind === 'opfs' && S.FS.readFile('/store/cache/frames/f1', { encoding: 'utf8' }) === 'frame, newer', JSON.stringify(got));
    fresh.closeAll();

    // No marker and no old store, but files: only a damaged marker leads
    // here, and the files are the user's.
    await fresh.root.getDirectoryHandle('anotherim-store').then((d) => d.removeEntry('store.json'));
    state.exists = false;
    S = await session();
    got = await openStore(S, env(fresh, { legacy: memLegacy(S, state) }));
    check('files without a marker or an old store are kept', got.marker?.from === 'recovered' && S.FS.readFile('/store/cache/frames/f1', { encoding: 'utf8' }) === 'frame, newer', JSON.stringify(got));
    fresh.closeAll();
}
{
    const fresh = new FakeOPFS();
    const state = { tree: oldTree, exists: true, existsThrows: true, mounts: 0, drops: 0, fake: fresh };
    const S = await session();
    const got = await openStore(S, env(fresh, { legacy: memLegacy(S, state) }));
    check('not knowing whether there is an old store is not taken for "none"', got.kind === 'idbfs' && !fresh.file('anotherim-store/store.json'), JSON.stringify(got));
}

// ---------------------------------------------------------------------------
console.log('\n  without OPFS:');
{
    const state = { tree: oldTree, exists: true, mounts: 0, drops: 0, fake: new FakeOPFS() };
    let S = await session();
    let got = await openStore(S, { navigator: { storage: undefined }, FileSystemSyncAccessHandle: undefined, legacy: memLegacy(S, state), log: quiet });
    check('a browser without sync access handles stays on IndexedDB', got.kind === 'idbfs' && S.FS.readFile('/store/cache/frames/f1', { encoding: 'utf8' }) === 'frame');
    S = await session();
    got = await openStore(S, { navigator: {}, FileSystemSyncAccessHandle: undefined, legacy: noLegacy, log: quiet });
    check('and one without IndexedDB either runs in memory', got.kind === 'memory');
    const asyncFake = new FakeOPFS();
    asyncFake.asyncHandles = true;
    S = await session();
    got = await openStore(S, env(asyncFake, { legacy: memLegacy(S, { ...state, fake: asyncFake }) }));
    check('nor does a Safari whose sync handles answer with promises', got.kind === 'idbfs', JSON.stringify(got));
}
{
    // A store in use that will not open is an error, not an empty store.
    const broken = new FakeOPFS();
    let S = await session();
    await openStore(S, env(broken, {}));
    broken.closeAll();
    const real = broken.root.getDirectoryHandle.bind(broken.root);
    broken.root.getDirectoryHandle = async (name, o) => {
        const d = await real(name, o);
        d.entries = async function* () {
            throw Object.assign(new Error('the disk is gone'), { name: 'UnknownError' });
        };
        return d;
    };
    S = await session();
    const err = await openStore(S, env(broken, {})).catch((e) => e);
    check('an OPFS store that fails to open fails the start, it is not replaced', err instanceof Error && err.name === 'UnknownError', String(err));
}

// ---------------------------------------------------------------------------
console.log('\n  the IndexedDB store, through IDBFS itself:');
/* An old build's store: IDBFS mounted at /store, a tree written and synced out to `idb`. */
async function seedIdb(idb, files = { 'config/accounts.db': bytes(50_000, 3), 'data/note': 'kept in IndexedDB' }) {
    globalThis.indexedDB = idb;
    const S = await session();
    S.FS.mkdir('/store');
    S.FS.mount(S.IDBFS, {}, '/store');
    for (const d of ['config', 'data', 'cache']) S.FS.mkdir(`/store/${d}`);
    for (const [p, data] of Object.entries(files)) S.FS.writeFile(`/store/${p}`, data);
    await new Promise((res, rej) => S.FS.syncfs(false, (e) => (e ? rej(e) : res())));
    S.IDBFS.quit();
}
const syncOut = (S) => new Promise((res, rej) => S.FS.syncfs(false, (e) => (e ? rej(e) : res())));
const noted = () => {
    const lines = [];
    const note = (...a) => lines.push(a.map((x) => (x instanceof Error ? x.message : String(x))).join(' '));
    return { lines, log: { warn: note, error: note, log: note } };
};
{
    const idb = new FakeIndexedDB();
    await seedIdb(idb);
    check('(an old build\'s store is rows in IndexedDB)', idb.rows('/store')?.size === 5 && idb.connections.size === 0, String(idb.rows('/store')?.size));

    let S = await session();
    check('IDBFS is the old store where there is IndexedDB', idbfsLegacy(S, idb).available() === true);
    const none = idbfsLegacy(S, null);
    check('and there is none without it', none.available() === false && (await none.exists()) === false);
    check('the old store is found by databases()', (await idbfsLegacy(S, idb).exists()) === true);
    check('and not where there is none', (await idbfsLegacy(S, new FakeIndexedDB()).exists()) === false);
    {
        // No databases() (Safari before 14): an open without a version, its
        // upgrade aborted when there was nothing to open.
        const old = new FakeIndexedDB();
        old.dbs = idb.dbs;
        old.noDatabases = true;
        check('without databases() an open finds it', (await idbfsLegacy(S, old).exists()) === true && old.opens === 1);
        check('and closes what it opened', old.connections.size === 0);
        const empty = new FakeIndexedDB();
        empty.noDatabases = true;
        check('and an open that would have made the database says none', (await idbfsLegacy(S, empty).exists()) === false);
        check('without leaving one made behind', empty.dbs.size === 0);
    }

    // The move, with store.js's own IDBFS legacy (no `legacy` in env).
    const opfs = new FakeOPFS();
    S = await session();
    let got = await openStore(S, { navigator: { storage: opfs.storage }, FileSystemSyncAccessHandle: SyncHandle, log: quiet });
    check('a store in IndexedDB is moved into OPFS, read through IDBFS', got.kind === 'opfs' && got.marker?.from === 'idbfs' && got.migrated?.files === 2, JSON.stringify(got));
    check('every byte of it', same(S.FS.readFile('/store/config/accounts.db'), bytes(50_000, 3)) && S.FS.readFile('/store/data/note', { encoding: 'utf8' }) === 'kept in IndexedDB');
    check('and the IndexedDB database is deleted after', !idb.dbs.has('/store') && idb.connections.size === 0, [...idb.dbs.keys()].join(' '));
    opfs.closeAll();

    // Without OPFS: the session runs on IDBFS, and what it writes is there next time.
    const idb2 = new FakeIndexedDB();
    await seedIdb(idb2);
    S = await session();
    got = await openStore(S, { navigator: {}, FileSystemSyncAccessHandle: undefined, log: quiet });
    check('without OPFS the IndexedDB store is mounted as it is', got.kind === 'idbfs' && S.FS.readFile('/store/data/note', { encoding: 'utf8' }) === 'kept in IndexedDB', JSON.stringify(got));
    S.FS.writeFile('/store/data/later', 'written on IDBFS');
    await syncOut(S);
    S.IDBFS.quit();
    S = await session();
    got = await openStore(S, { navigator: {}, FileSystemSyncAccessHandle: undefined, log: quiet });
    check('and what that session wrote is there at the next start', got.kind === 'idbfs' && S.FS.readFile('/store/data/later', { encoding: 'utf8' }) === 'written on IDBFS');
    S.IDBFS.quit();

    // The delete after the move fails: blocked by a connection someone else
    // holds, then refused. The store is in OPFS all the same, and the old
    // database goes at the start after those.
    const idb3 = new FakeIndexedDB();
    await seedIdb(idb3);
    const holder = await new Promise((res) => {
        const req = idb3.open('/store');
        req.onsuccess = () => res(req.result);
    });
    const opfs3 = new FakeOPFS();
    S = await session();
    let n = noted();
    got = await openStore(S, { navigator: { storage: opfs3.storage }, FileSystemSyncAccessHandle: SyncHandle, log: n.log });
    check('a delete blocked by another connection does not undo the move', got.kind === 'opfs' && got.marker?.from === 'idbfs' && S.FS.readFile('/store/data/note', { encoding: 'utf8' }) === 'kept in IndexedDB', JSON.stringify(got));
    check('the old database is left, and said so', idb3.dbs.has('/store') && n.lines.some((l) => /left for the next start/.test(l) && /still open/.test(l)), n.lines.join(' | '));
    holder.close();
    opfs3.closeAll();
    idb3.failDelete = true;
    S = await session();
    n = noted();
    got = await openStore(S, { navigator: { storage: opfs3.storage }, FileSystemSyncAccessHandle: SyncHandle, log: n.log });
    check('a delete that fails is tried again at the next start, the store opening anyway', got.kind === 'opfs' && !got.migrated && idb3.dbs.has('/store') && n.lines.some((l) => /the delete failed/.test(l)), n.lines.join(' | '));
    opfs3.closeAll();
    idb3.failDelete = false;
    S = await session();
    got = await openStore(S, { navigator: { storage: opfs3.storage }, FileSystemSyncAccessHandle: SyncHandle, log: quiet });
    check('and once it can, it is gone, the store untouched', got.kind === 'opfs' && !idb3.dbs.has('/store') && S.FS.readFile('/store/data/note', { encoding: 'utf8' }) === 'kept in IndexedDB');
    opfs3.closeAll();
    delete globalThis.indexedDB;
}

// ---------------------------------------------------------------------------
console.log('\n  when opening goes wrong:');
{
    let S = await session();
    let n = noted();
    let got = await openStore(S, {
        navigator: { storage: { getDirectory: async () => { throw Object.assign(new Error('site data is blocked'), { name: 'SecurityError' }); } } },
        FileSystemSyncAccessHandle: SyncHandle, legacy: noLegacy, log: n.log,
    });
    check('storage refused outright falls back past OPFS', got.kind === 'memory' && n.lines.some((l) => /no OPFS here/.test(l) && /blocked/.test(l)), n.lines.join(' | '));

    // An old store that will not mount: memory, and nothing left mounted at /store.
    for (const [what, halfway] of [['after mounting', true], ['before mounting', false]]) {
        S = await session();
        n = noted();
        const broken = {
            available: () => true,
            exists: async () => true,
            mount: async (at) => {
                if (halfway) S.FS.mount(S.MEMFS, {}, at);
                throw new Error('IndexedDB would not read');
            },
            drop: async () => {},
        };
        got = await openStore(S, { navigator: {}, FileSystemSyncAccessHandle: undefined, legacy: broken, log: n.log });
        check(`an old store failing ${what} leaves a memory session`, got.kind === 'memory' && n.lines.some((l) => /memory only/.test(l)), n.lines.join(' | '));
        check('with nothing mounted at /store', !S.FS.isMountpoint(S.FS.lookupPath('/store').node) && S.FS.isDir(S.FS.stat('/store').mode));
    }

    // A failed copy whose clean-up fails too: still the old store, no marker.
    const fresh = new FakeOPFS();
    fresh.quotaBytes = 100_000;
    const state = { tree: oldTree, exists: true, mounts: 0, drops: 0, fake: fresh };
    S = await session();
    S.OPFSFS.resetPool = () => {
        throw new Error('the clean-up failed too');
    };
    got = await openStore(S, env(fresh, { legacy: memLegacy(S, state) }));
    check('a copy that fails and cannot be cleared still keeps the old store', got.kind === 'idbfs' && Boolean(got.migrationError) && !fresh.file('anotherim-store/store.json') && state.drops === 0, JSON.stringify(got));

    // A copy that reads back other than it was written is not a copy.
    const fresh2 = new FakeOPFS();
    const state2 = { tree: oldTree, exists: true, mounts: 0, drops: 0, fake: fresh2 };
    S = await session();
    const read = S.FS.read.bind(S.FS);
    S.FS.read = (stream, buf, off, len, pos) => {
        const n = read(stream, buf, off, len, pos);
        if (String(stream.path).startsWith('/store-opfs/') && n > 0) buf[off] ^= 1;
        return n;
    };
    got = await openStore(S, env(fresh2, { legacy: memLegacy(S, state2) }));
    S.FS.read = read;
    check('a file that reads back changed fails the move', got.kind === 'idbfs' && /did not read back as written/.test(got.migrationError ?? ''), JSON.stringify(got));
    check('which leaves the old store where it was', state2.drops === 0 && !fresh2.file('anotherim-store/store.json') && S.FS.readFile('/store/cache/frames/f1', { encoding: 'utf8' }) === 'frame');

    // What a failure that is not an Error says.
    for (const [thrown, said] of [[{ errno: 28 }, 'errno 28'], ['no room', 'no room']]) {
        const fresh3 = new FakeOPFS();
        const state3 = { tree: oldTree, exists: true, mounts: 0, drops: 0, fake: fresh3 };
        S = await session();
        const legacy = memLegacy(S, state3);
        const mount = legacy.mount;
        let first = true;
        legacy.mount = async (at) => {
            if (first) {
                first = false;
                throw thrown;
            }
            return mount(at);
        };
        got = await openStore(S, env(fresh3, { legacy }));
        check(`a move failing with ${JSON.stringify(thrown)} says "${said}"`, got.kind === 'idbfs' && got.migrationError === said, JSON.stringify(got));
    }

    // A marker that is not one: the store's files are kept, the marker made again.
    for (const [what, text] of [['cut short', '{"version":1,"fr'], ['not an object', 'null']]) {
        const f = new FakeOPFS();
        S = await session();
        await openStore(S, env(f, {}));
        S.FS.writeFile('/store/data/mine', 'still mine');
        S.OPFSFS.flushAll(S.FS.lookupPath('/store').node.mount.opts.pool);
        f.closeAll();
        const marker = f.file('anotherim-store/store.json');
        marker.data = new TextEncoder().encode(text);
        marker.durable = marker.data.slice();
        S = await session();
        got = await openStore(S, env(f, {}));
        const again = JSON.parse(new TextDecoder().decode(f.file('anotherim-store/store.json').data));
        check(`a marker ${what} is no marker: the files are kept`, got.kind === 'opfs' && got.marker?.from === 'recovered' && S.FS.readFile('/store/data/mine', { encoding: 'utf8' }) === 'still mine', JSON.stringify(got));
        check('and the marker is whole again', again.from === 'recovered' && again.version === 1);
        f.closeAll();
    }
}

// ---------------------------------------------------------------------------
console.log('\n  the filesystem\'s edges:');
{
    const EPERM = 63, EINVAL = 28, ENOSPC = 51, EIO = 29;
    const f = new FakeOPFS();
    let S = await session();
    await openStore(S, env(f, {}));
    let F = S.FS;
    const O = S.OPFSFS;
    let pool = F.lookupPath('/store').node.mount.opts.pool;
    const consoleError = console.error;
    const errors = [];
    console.error = (...a) => errors.push(a.map(String).join(' '));

    F.writeFile('/store/data/x', 'x');
    const data = F.lookupPath('/store/data').node;
    check('a lookup the name cache misses finds the node in its directory', O.node_ops.lookup(data, 'x') === F.lookupPath('/store/data/x').node);
    check('a symlink is refused', errno(() => F.symlink('/store/data/x', '/store/data/link')) === EPERM && errno(() => F.lstat('/store/data/link')) === ENOENT);
    check('and there is no link to read', errno(() => F.readlink('/store/data/x')) === EINVAL);
    check('a node that is neither file nor directory is refused', errno(() => O.createNode(data, 'dev', 0o20666, 0)) === EPERM && !('dev' in data.contents));

    // Out of free slots: ENOSPC now, a refill behind it.
    const spare = pool.free.splice(0);
    errors.length = 0;
    check('a create with no free slot is ENOSPC', errno(() => F.writeFile('/store/data/full', 'x')) === ENOSPC && errno(() => F.stat('/store/data/full')) === ENOENT);
    check('and says so', errors.some((e) => /no free slot/.test(e)));
    await pool.refilling;
    check('the pool is refilled behind it', pool.free.length >= O.MIN_FREE);
    pool.free.push(...spare);
    pool.free.sort((a, b) => a.id - b.id);

    // A create whose slot cannot be written: undone, the slot back first in line.
    const next = pool.free[0];
    const truncate = next.handle.truncate;
    next.handle.truncate = () => { throw Object.assign(new Error('quota'), { name: 'QuotaExceededError' }); };
    check('a create the disk has no room for is ENOSPC', errno(() => F.writeFile('/store/data/nospace', 'x')) === ENOSPC);
    check('and leaves no name, its slot free and first again', errno(() => F.stat('/store/data/nospace')) === ENOENT && !('nospace' in data.contents) && pool.free[0] === next && next.kind === O.KIND_FREE);
    next.handle.truncate = truncate;

    // Any other OPFS failure is EIO, said on the console.
    F.writeFile('/store/data/r1', 'r1');
    const r1 = F.lookupPath('/store/data/r1').node.slot;
    const write = r1.handle.write;
    r1.handle.write = () => { throw new Error('the disk is gone'); };
    errors.length = 0;
    check('a write OPFS refuses is EIO', errno(() => F.writeFile('/store/data/r1', 'more')) === EIO && errors.some((e) => /I\/O failed/.test(e)));
    check('a rename whose header cannot be written fails', errno(() => F.rename('/store/data/r1', '/store/data/r2')) === EIO);
    r1.handle.write = write;
    check('and leaves the file under its old name', F.lookupPath('/store/data/r1').node.slot === r1 && errno(() => F.stat('/store/data/r2')) === ENOENT && Object.keys(data.contents).includes('r1'));

    // Directories over directories.
    F.mkdir('/store/data/d1');
    F.writeFile('/store/data/d1/f', 'in d1');
    F.mkdir('/store/data/d2');
    const d2slot = F.lookupPath('/store/data/d2').node.slot;
    F.rename('/store/data/d1', '/store/data/d2');
    check('a directory renamed over an empty one replaces it', F.readFile('/store/data/d2/f', { encoding: 'utf8' }) === 'in d1' && errno(() => F.stat('/store/data/d1')) === ENOENT);
    check('and the replaced one\'s slot is freed', d2slot.kind === O.KIND_FREE && pool.free.includes(d2slot));
    F.mkdir('/store/data/d3');
    check('over one with something in it, ENOTEMPTY', errno(() => F.rename('/store/data/d3', '/store/data/d2')) === ENOTEMPTY && F.isDir(F.stat('/store/data/d3').mode));

    // A duplicated stream keeps an unlinked file as the original does.
    F.writeFile('/store/data/dup', 'two readers');
    const s1 = F.open('/store/data/dup', 'r');
    const s2 = F.dupStream(s1);
    const dupSlot = s1.node.slot;
    F.unlink('/store/data/dup');
    F.close(s1);
    const buf = new Uint8Array(11);
    F.read(s2, buf, 0, 11, 0);
    check('a duplicated stream still reads an unlinked file after the first closes', new TextDecoder().decode(buf) === 'two readers' && !pool.free.includes(dupSlot));
    F.close(s2);
    check('and the slot is freed at the last close', pool.free.includes(dupSlot));

    // fallocate and msync.
    F.writeFile('/store/data/sized', 'abc');
    let st = F.open('/store/data/sized', 'r+');
    st.stream_ops.allocate(st, 0, 10_000);
    check('allocate makes a file that long', F.stat('/store/data/sized').size === 10_000 && F.readFile('/store/data/sized')[9_999] === 0);
    st.stream_ops.allocate(st, 0, 10);
    check('and never shorter', F.stat('/store/data/sized').size === 10_000);
    F.msync(st, new Uint8Array([7, 8, 9]), 4, 3, 0);
    F.close(st);
    const back = F.readFile('/store/data/sized');
    check('msync writes a mapping back at its offset', back[4] === 7 && back[6] === 9 && back[0] === 97);

    // The persistence pass when OPFS will not flush: an error, not silence.
    F.writeFile('/store/data/dirty', 'unflushed');
    f.failFlush = true;
    let synced = 'pending';
    F.syncfs(false, (err) => (synced = err));
    await new Promise((r) => setTimeout(r, 10));
    check('a persistence pass that cannot flush reports EIO', synced?.errno === EIO, String(synced));

    // SQLite's xSync when the flush fails: an I/O error to SQLite, not a crash.
    f.failFlush = false;
    let out = await S.tcl(`
        package require sqlite3
        sqlite3 db /store/data/sync.db
        db eval {CREATE TABLE t (v)}
        list ok
    `);
    f.failFlush = true;
    out = await S.tcl('list [catch {db eval {INSERT INTO t VALUES (1)}} msg] $msg');
    check('a commit whose fsync fails is an I/O error to SQLite', /^ok 1 .*(disk I\/O error|I\/O)/.test(out ?? ''), out);
    f.failFlush = false;
    out = await S.tcl('db eval {INSERT INTO t VALUES (2)}; db onecolumn {SELECT count(*) FROM t WHERE v = 2}');
    check('and the database goes on once it can', out === 'ok 1', out);
    await S.tcl('db close');
    console.error = consoleError;
    f.closeAll();

    // Slots that are not what a header says: zeros are free, anything else is kept aside.
    const dir = f.dir('anotherim-store');
    const put = async (name, bytesOf) => {
        const h = await (await dir.getFileHandle(name, { create: true })).createSyncAccessHandle();
        h.write(bytesOf, { at: 0 });
        h.flush();
        h.close();
    };
    await put('s9000', new Uint8Array(4096));
    await put('s9001', bytes(5000, 9));
    S = await session();
    await openStore(S, env(f, {}));
    pool = S.FS.lookupPath('/store').node.mount.opts.pool;
    // Free, so kept as a spare or, past MIN_FREE, removed (OPFSFS.trim).
    const zeros = pool.slots.get(9000);
    check('a slot of zeros is a free slot', zeros ? zeros.kind === S.OPFSFS.KIND_FREE && pool.free.includes(zeros) : !dir.children.has('s9000'));
    check('a slot that is not ours is kept aside, its bytes untouched', pool.bad.includes(pool.slots.get(9001)) && same(f.file('anotherim-store/s9001').data, bytes(5000, 9)));
    f.closeAll();

    // A Safari whose handles are promises, with a pool already there: refused, every handle let go.
    f.asyncHandles = true;
    S = await session();
    const refused = await S.OPFSFS.openPool(dir).catch((e) => e);
    f.asyncHandles = false;
    check('a pool whose handles answer with promises is refused', refused?.code === 'unsupported', String(refused));
    check('and every handle it opened is closed again', [...dir.children.values()].every((c) => !c.handle));

    // A refill that a close overtakes: what it made is closed, not added.
    const other = await f.root.getDirectoryHandle('other', { create: true });
    const p = await S.OPFSFS.openPool(other);
    const made = p.free.length;
    p.free.splice(0);
    const refill = S.OPFSFS.refill(p);
    S.OPFSFS.closePool(p);
    await refill;
    check('a refill finishing after the close adds nothing', made === S.OPFSFS.MIN_FREE && p.free.length === 0);
    check('and leaves no handle open', [...other.children.values()].every((c) => !c.handle) && other.children.size === 2 * made);
}

// ---------------------------------------------------------------------------
console.log('\n  a damaged tree, mounted:');
{
    const f = new FakeOPFS();
    let S = await session();
    await openStore(S, env(f, {}));
    const F = S.FS;
    const O = S.OPFSFS;
    const pool = F.lookupPath('/store').node.mount.opts.pool;
    const slotOf = (p) => F.lookupPath(p).node.slot;
    // A file whose directory's header is gone.
    F.mkdir('/store/data/gone');
    F.writeFile('/store/data/gone/f', 'orphaned');
    const orphan = slotOf('/store/data/gone/f');
    O.freeSlot(pool, slotOf('/store/data/gone'));
    // Two directories, each the other's parent.
    F.mkdir('/store/data/a');
    F.mkdir('/store/data/b');
    const [a, b] = [slotOf('/store/data/a'), slotOf('/store/data/b')];
    a.parent = b.id;
    O.writeHeader(pool, a);
    b.parent = a.id;
    O.writeHeader(pool, b);
    // Two directories by one name.
    F.mkdir('/store/data/d1');
    F.mkdir('/store/data/d2');
    const d2 = slotOf('/store/data/d2');
    d2.name_ = 'd1';
    O.writeHeader(pool, d2);
    // Two files by one name, the newer header in the lower slot (it is placed first).
    F.writeFile('/store/data/p', 'the newer');
    F.writeFile('/store/data/q', 'the older');
    const [p, q] = [slotOf('/store/data/p'), slotOf('/store/data/q')];
    p.name_ = 'q';
    O.writeHeader(pool, p);
    O.flushAll(pool);
    f.closeAll();

    S = await session();
    await openStore(S, env(f, {}));
    const G = S.FS;
    const top = G.readdir('/store');
    check('a file whose directory is gone comes back at the top', G.readFile(`/store/.orphan-${orphan.id}-f`, { encoding: 'utf8' }) === 'orphaned', top.join(' '));
    const loop = top.filter((n) => /^\.orphan-\d+-[ab]$/.test(n));
    check('two directories that are each other\'s parent: one at the top, the other in it', loop.length === 1 && G.readdir(`/store/${loop[0]}`).some((n) => n === 'a' || n === 'b'), top.join(' '));
    const inData = G.readdir('/store/data');
    check('two directories by one name are both kept', inData.includes('d1') && inData.includes(`.orphan-${d2.id}-d1`), inData.join(' '));
    check('two files by one name: the newer header wins wherever it is', G.readFile('/store/data/q', { encoding: 'utf8' }) === 'the newer' && !inData.includes('p'), inData.join(' '));
    const pool2 = G.lookupPath('/store').node.mount.opts.pool;
    check('and the older one\'s slot is freed', pool2.slots.get(q.id)?.kind === S.OPFSFS.KIND_FREE);
    f.closeAll();
}

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
