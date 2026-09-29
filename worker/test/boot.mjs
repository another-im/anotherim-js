/*
 * The next rung: can the interpreter load its own library, tcllib, and
 * Tacky's own packages?
 *
 * The C extensions are not here yet, so the last checks are about *how far*
 * the tree gets and exactly what it stops on -- which is the useful answer at
 * this stage. A package that fails is named, not hidden.
 */
import createBoot from '../build/tclboot.mjs';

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
    locateFile: (file) => new URL(`../build/${file}`, import.meta.url).pathname,
});
const call = (fn, types = [], args = []) => Module.ccall(fn, 'number', types, args);
const evalTcl = (script) => {
    call('boot_eval', ['string'], [script]);
    return log.at(-1);
};

check('Tcl_Init found its library', call('boot_init') === 0, log.at(-1));
check('the linked-in extensions registered', log.at(-1)?.startsWith('ok extensions'), log.at(-1));

check('the filesystem is mounted', evalTcl('file exists /tcl/library/init.tcl') === 'ok 1');
check('Tacky’s scripts are mounted', evalTcl('file isdirectory /tcl/tacky/taco') === 'ok 1');

// tcllib, which everything above it needs.
for (const pkg of ['snit', 'json', 'json::write', 'base64', 'sha1', 'control']) {
    const out = evalTcl(`package require ${pkg}`);
    check(`package require ${pkg}`, out.startsWith('ok '), out);
}

// Tacky's own packages that need no C extension.
for (const pkg of ['jid', 'lenpipe']) {
    const out = evalTcl(`package require ${pkg}`);
    check(`package require ${pkg}`, out.startsWith('ok '), out);
}

/*
 * Storage, for real.
 *
 * `package require apstore` succeeding only says the Tcl layer loaded. These
 * drive it: SQLite itself, compiled from Rust's bundled copy under emcc, with
 * the whole schema and the chat-history tables in it. The interesting one is
 * the last: the database is a *file*, on Emscripten's filesystem, in WAL mode
 * -- which is what makes persistence later a matter of choosing a filesystem
 * rather than writing a second backend.
 */
console.log('\n  storage:');
const store = evalTcl('set h [tacky::storage::ephemeral]');
check('tacky::storage::ephemeral opens a store', store.startsWith('ok '), store);

check(
    'add_account returns an id',
    evalTcl(`tacky::storage::call $h add_account {{"jid":"me@example.test"}}`) === 'ok {"account":1}',
    log.at(-1),
);
check(
    'accounts reads it back',
    evalTcl('tacky::storage::call $h accounts {}').includes('me@example.test'),
    log.at(-1),
);
check(
    'a second account with the same JID is refused',
    evalTcl(`catch {tacky::storage::call $h add_account {{"jid":"me@example.test"}}} e; lindex $::errorCode 3`)
        === 'ok DUPLICATE_ACCOUNT',
    log.at(-1),
);
check(
    'flush reports a watermark',
    evalTcl('tacky::storage::call $h flush {}').startsWith('ok {"committed"'),
    log.at(-1),
);
check('close releases the handle', evalTcl('tacky::storage::close $h') === 'ok ', log.at(-1));

// A file, in WAL mode, on Emscripten's filesystem.
check(
    'a file-backed store opens, writes and reopens',
    evalTcl(`
        set f [tacky::storage::open /tmp/boot.db]
        tacky::storage::call $f add_account {{"jid":"disk@example.test"}}
        tacky::storage::call $f flush {}
        tacky::storage::close $f
        set f [tacky::storage::open /tmp/boot.db]
        set out [tacky::storage::call $f accounts {}]
        tacky::storage::close $f
        set out
    `).includes('disk@example.test'),
    log.at(-1),
);

/*
 * The guard that matters more than it looks. `PRAGMA key` against plain SQLite
 * is an unknown pragma, and SQLite ignores unknown pragmas *silently* -- so
 * without an explicit refusal a passphrase would look accepted and the
 * database would be written in the clear. There is no SQLCipher in this build
 * and there is not meant to be one.
 */
check(
    'a passphrase is refused rather than quietly ignored',
    evalTcl('catch {tacky::storage::open /tmp/keyed.db -passphrase hunter2} e; set e')
        .includes('no SQLCipher'),
    log.at(-1),
);

/*
 * Every linked-in extension answers `package require` with its own version,
 * not a stand-in's 0.0: the bindings of another-tacky's crates (ext/), the
 * OMEMO binding (tacky-omemo/tcl) and the standalone tclcrypto and tclotr.
 */
for (const pkg of ['tackystorage', 'tackyxml', 'tackyhttp', 'tackycore', 'tackyomemo', 'tclcrypto', 'tclotr']) {
    check(`${pkg} is the real extension`, evalTcl(`package require ${pkg}`) === 'ok 0.1', log.at(-1));
}

/*
 * tclcrypto, compiled in: the registration hashcash (mod_registry_pow) is
 * solved natively here as on the desktop. A counter it finds must hash, by
 * node's own SHA-256, to a digest ending in the label, and a difficulty-5
 * stamp -- about a million digests -- must take seconds, not the minutes
 * pure Tcl needed.
 */
{
    const started = Date.now();
    const out = evalTcl('set c [::tclcrypto::hashcash_solve example.org 5bd3a 0 5000000]');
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
 * `tclwuffs` is stubbed (tcl/stubs), so it no longer appears here; the a/v
 * extensions were already stubbed upstream and are not ports at all -- a
 * browser has WebRTC.
 */
const EXTENSIONS = ['tdom', 'tclwuffs', 'tackyomemo', 'tackystorage', 'tackyxml', 'tackyhttp', 'tackycore', 'tclcrypto', 'tclotr', 'Thread'];

console.log('\n  the frontier -- what each package still needs:');
for (const pkg of ['xmppnode', 'apstore', 'taco']) {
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
