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
 * have read back. The real IDBFS path is the one tools/bench-store.mjs drives
 * in Chromium, from a store seeded in IndexedDB.
 */
import { openStore, StoreBusyError, LOCK } from '../web/store.js';
import { FakeLocks, FakeOPFS } from './fake-opfs.mjs';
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
            Module.FS.mount(Module.FS.filesystems.MEMFS, {}, at);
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
    got = await openStore(S, env(fresh, { legacy: memLegacy(S, state) }));
    check('the next start moves it', got.kind === 'opfs' && got.marker?.from === 'idbfs', JSON.stringify(got));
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

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
