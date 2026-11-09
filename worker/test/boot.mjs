/*
 * The next rung: can the interpreter load its own library, tcllib, and
 * Tacky's own packages?
 *
 * Every C extension the browser build has is linked in now (tclboot.c), so
 * the last checks are about *how far* the tree gets and exactly what it stops
 * on -- which is still the useful answer when one goes missing. A package
 * that fails is named, not hidden.
 */
// The build under test: build/, or TACKY_BUILD's (`make coverage` links its own).
const BUILD = new URL(process.env.TACKY_BUILD ? `file://${process.env.TACKY_BUILD.replace(/\/?$/, '/')}` : '../build/', import.meta.url);
const { default: createBoot } = await import(new URL('tclboot.mjs', BUILD).href);

const log = [];
globalThis.bootReport = (line) => {
    log.push(line);
    console.log('   [tcl]', line);
};

let failures = 0;
const check = (name, ok, detail = '') => {
    console.log(`${ok ? ' ok ' : 'FAIL'}  ${name}${detail ? ` -- ${detail}` : ''}`);
    if (!ok) failures++;
};

// The .wasm and the preloaded .data sit beside the .mjs, but Emscripten
// resolves them against the process's working directory, not the module's.
const Module = await createBoot({
    locateFile: (file) => new URL(file, BUILD).pathname,
});
const call = (fn, types = [], args = []) => Module.ccall(fn, 'number', types, args);
const evalTcl = (script) => {
    call('boot_eval', ['string'], [script]);
    return log.at(-1);
};

check('Tcl_Init found its library', call('boot_init') === 0, log.at(-1));
check('the linked-in extensions registered', log.at(-1)?.startsWith('ok extensions'), log.at(-1));

check('the filesystem is mounted', evalTcl('file exists /tcl/library/init.tcl') === 'ok 1');
check('Tacky’s scripts are mounted', evalTcl('file isdirectory /tcl/tacky/xmpp') === 'ok 1');

// tcllib, which everything above it needs (the modules libtacky's
// platforms/wasm.mk stages: JSON is the core extension's since alpha7).
for (const pkg of ['snit', 'base64', 'sha1', 'control']) {
    const out = evalTcl(`package require ${pkg}`);
    check(`package require ${pkg}`, out.startsWith('ok '), out);
}

// Tacky's own packages that need no C extension: the XMPP primitives (jid
// and the node dicts, the packages jid and xmppnode until alpha7).
for (const pkg of ['tacky::xmpp']) {
    const out = evalTcl(`package require ${pkg}`);
    check(`package require ${pkg}`, out.startsWith('ok '), out);
}

/*
 * Storage, for real.
 *
 * The store is the sqlite3 Tcl package (the superproject's LOCALSTORE.md §2):
 * SQLCipher's amalgamation and its tclsqlite.c, the same two files the
 * desktop's package is built from, compiled under emcc without the codec.
 * These drive it: a database that is a *file*, on Emscripten's filesystem,
 * in WAL mode, with FTS5 for the history -- which is what makes persistence
 * a matter of choosing a filesystem rather than writing a second backend.
 * SQLCipher 4.20.0 (libtacky 1.2.5) carries SQLite 3.54.1.
 */
console.log('\n  storage:');
const sqlite = evalTcl('package require sqlite3');
check('sqlite3 is the linked-in package, at the amalgamation’s version', sqlite === 'ok 3.54.1', sqlite);
check(
    'a file-backed database opens in WAL mode',
    evalTcl('sqlite3 bootdb /tmp/boot.db; bootdb eval {PRAGMA journal_mode = WAL}') === 'ok wal',
    log.at(-1),
);
check(
    'it writes, closes and reopens',
    evalTcl(`
        bootdb eval {CREATE TABLE accounts (id INTEGER PRIMARY KEY, jid TEXT UNIQUE NOT NULL)}
        bootdb eval {INSERT INTO accounts (jid) VALUES ('disk@example.test')}
        bootdb close
        sqlite3 bootdb /tmp/boot.db
        bootdb eval {SELECT jid FROM accounts}
    `) === 'ok disk@example.test',
    log.at(-1),
);
check(
    'a second row with the same JID is refused by the constraint',
    evalTcl(`catch {bootdb eval {INSERT INTO accounts (jid) VALUES ('disk@example.test')}} e; set e`)
        .includes('UNIQUE'),
    log.at(-1),
);
check(
    'FTS5 is compiled in',
    evalTcl(`
        bootdb eval {CREATE VIRTUAL TABLE ft USING fts5(body)}
        bootdb eval {INSERT INTO ft (body) VALUES ('the store runs in a browser')}
        bootdb eval {SELECT count(*) FROM ft WHERE ft MATCH 'browser'}
    `) === 'ok 1',
    log.at(-1),
);

/*
 * The guard that matters more than it looks. `PRAGMA key` against plain SQLite
 * is an unknown pragma, and SQLite ignores unknown pragmas *silently* -- so a
 * passphrase would look accepted and the database would be written in the
 * clear. tacky::core::storage asks `PRAGMA cipher_version` first and refuses a key
 * when it is empty (HasCodec); this build must answer empty, and must refuse.
 * There is no SQLCipher in this build and there is not meant to be one.
 */
check('the package carries no codec', evalTcl('bootdb eval {PRAGMA cipher_version}') === 'ok ', log.at(-1));
evalTcl('bootdb close');
check(
    'a keyed store is refused rather than quietly written in the clear',
    evalTcl(`
        package require tacky::core::storage
        catch {tacky_store %AUTO% -path /tmp/keyed.db -rawkey [string repeat a 32]} e; set e
    `).includes('SQLCipher'),
    log.at(-1),
);
check(
    'tacky_store opens a transient store and runs the schema',
    // At the schema version the store's code writes, whatever that is now
    // (2 since the store's first migration), and never 0.
    evalTcl(`
        set s [tacky_store %AUTO% -transient 1]
        set v [[$s db] onecolumn {PRAGMA user_version}]
        $s destroy
        expr {$v > 0 && $v == $::tacky::core::storage::SCHEMA_VERSION}
    `) === 'ok 1',
    log.at(-1),
);

/*
 * The keyring, the core extension's commands on the storage side: the
 * <store>.keys file, Argon2id, XChaCha20-Poly1305 and random bytes over
 * tacky_keyring_* (LOCALSTORE.md §3), through the typed Tcl layer
 * tacky::core::keyring (0.2: `unwrap` answers a dict with the DEK in it). A keyring written here
 * unwraps here; the KDF is the full one (64 MiB, three passes), so the timing
 * is printed -- it is the cost of unlocking a profile in a browser.
 */
console.log('\n  keyring:');
check('package require tacky::core::keyring', evalTcl('package require tacky::core::keyring') === 'ok 0.2', log.at(-1));
check('random bytes come from the keyring', evalTcl('string length [::tacky::core::keyring::random 16]') === 'ok 16', log.at(-1));
check('no keyring where none was written', evalTcl('::tacky::core::keyring::exists /tmp/none.keys') === 'ok 0', log.at(-1));
{
    const started = Date.now();
    const dek = evalTcl('set dek [::tacky::core::keyring::new /tmp/boot.keys {kind passphrase secret hunter2}]; string length $dek');
    check('a keyring is written with a fresh 32-byte DEK', dek === 'ok 32', `${dek} in ${Date.now() - started}ms`);
    check(
        'and the file it wrote reads back as one passphrase slot',
        evalTcl('dict get [::tacky::core::keyring::info /tmp/boot.keys] slots') === 'ok passphrase',
        log.at(-1),
    );
    /*
     * Not asserted: `::tacky::core::keyring::exists` on that same file. It answers 0
     * here while Tcl's `file exists` says 1 and `info` above reads the file:
     * the crate's `Keyring::exists` is `Path::is_file()`, and Rust 1.85.1's
     * std for wasm32-unknown-emscripten does not agree with Emscripten
     * 3.1.69 about what `stat` returns (a toolchain trap, reported to the
     * keyring's package on 2026-09-29). Printed so a fixed toolchain or
     * crate shows up here.
     */
    console.log(`  --  ::tacky::core::keyring::exists on the file just written: ${evalTcl('::tacky::core::keyring::exists /tmp/boot.keys')} (Tcl: ${evalTcl('file exists /tmp/boot.keys')})`);
    check(
        'the passphrase unwraps the same DEK',
        evalTcl('expr {[dict get [::tacky::core::keyring::unwrap /tmp/boot.keys {kind passphrase secret hunter2}] dek] eq $dek}') === 'ok 1',
        log.at(-1),
    );
    check(
        'a wrong passphrase is refused with its code',
        evalTcl('catch {::tacky::core::keyring::unwrap /tmp/boot.keys {kind passphrase secret nope}} e; lindex $::errorCode 3')
            === 'ok WRONG_SECRET',
        log.at(-1),
    );
    console.log(`  keyring new + 2 unwraps: ${Date.now() - started}ms`);
}
check(
    'seal and open round-trip (XChaCha20-Poly1305)',
    evalTcl(`
        set key [::tacky::core::keyring::random 32]; set nonce [::tacky::core::keyring::random 24]
        ::tacky::core::keyring::open $key $nonce aad [::tacky::core::keyring::seal $key $nonce aad "sealed in a browser"]
    `) === 'ok sealed in a browser',
    log.at(-1),
);

/*
 * Every linked-in extension answers `package require` with its own version,
 * not a stand-in's 0.0: the bindings of libtacky's crates (ext/core,
 * ext/omemo, ext/crypto). sqlite3 answered above with the amalgamation's
 * version.
 */
for (const [pkg, version] of [['tacky::core', '0.1'], ['tacky::omemo', '0.2'], ['tacky::crypto', '0.2']]) {
    check(`${pkg} is the real extension`, evalTcl(`package require ${pkg}`) === `ok ${version}`, log.at(-1));
}

/*
 * tacky::http is Tcl (libtacky's tacky/http, staged under /tcl/tacky), not
 * a linked-in extension: `package require tacky::http` resolves to its 0.2
 * from source. Its https would need tacky::core::net::tls, which the
 * worker's core does not have and never needs: the page moves the bytes
 * (-transfer memory: the page fetches), so nothing here asks for it.
 */
check('tacky::http is the Tcl package', evalTcl('package require tacky::http') === 'ok 0.2', log.at(-1));
check('and brings no TLS with it', evalTcl('package provide tacky::core::net::tls') === 'ok ', log.at(-1));

/*
 * tacky::crypto, compiled in: the registration hashcash (mod_registry_pow) is
 * solved natively here as on the desktop. A counter it finds must hash, by
 * node's own SHA-256, to a digest ending in the label, and a difficulty-5
 * stamp -- about a million digests -- must take seconds, not the minutes
 * pure Tcl needed.
 */
{
    const started = Date.now();
    const out = evalTcl('set c [::tacky::crypto::hashcash_solve example.org 5bd3a 0 5000000]');
    const counter = out.replace(/^ok /, '');
    const { createHash } = await import('node:crypto');
    const hex = createHash('sha256').update(`example.org${counter}`).digest('hex');
    check('hashcash_solve finds a stamp the server accepts', /^\d+$/.test(counter) && hex.endsWith('5bd3a'), `${out} -> ${hex}`);
    check('and finds a difficulty-5 one in seconds', Date.now() - started < 20_000, `${Date.now() - started}ms`);
}

/*
 * The frontier.
 *
 * Everything above works. What is left between here and a real backend in the
 * browser is reported rather than asserted: which extension each package stops
 * at. A package that stops on something that is *not* a missing extension is a
 * real problem rather than unfinished work, and fails the run.
 *
 * `tclwuffs` is gone (the user's ruling of 2026-09-29: thumbnails are the
 * hosts' job), so it no longer appears here; the a/v extensions were
 * already stubbed upstream and are not ports at all -- a browser has WebRTC.
 */
const EXTENSIONS = ['tdom', 'tacky::omemo', 'sqlite3', 'tacky::core', 'tacky::crypto', 'Thread'];

console.log('\n  the frontier -- what each package still needs:');
for (const pkg of ['tacky::xmpp', 'tacky::core::storage', 'tacky::xmpp::client']) {
    const out = evalTcl(`package require ${pkg}`);
    if (out.startsWith('ok ')) {
        check(`package require ${pkg}`, true, out);
        continue;
    }
    const why = out.replace(/^FAIL /, '');
    const missing = EXTENSIONS.find((e) => why.includes(e));
    console.log(`  --  ${pkg.padEnd(8)} stops at ${missing ? `the ${missing} extension` : why}`);
    check(`${pkg} stops only on a missing extension`, Boolean(missing), missing ? '' : why);
}

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
