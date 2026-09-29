/*
 * Does the ratchet actually run under Emscripten?
 *
 * `tackyomemo` was the last stub in this build, and the only one that had to
 * become real rather than become a browser API: a page has WebRTC and it has
 * `fetch`, and it has nothing at all that is a double ratchet. Underneath this
 * file are LibreSSL's libcrypto, libomemo-c (libsignal-protocol-c) and
 * tacky-omemo, all compiled for wasm32 and linked into the same binary as
 * Tcl and SQLite.
 *
 * What is asserted is the whole X3DH handshake and one ratchet step, both ends
 * of it inside the one wasm heap: two identities with real keys, a bundle
 * published by one and consumed by the other, a message encrypted to it and
 * decrypted back. A stub could pass none of it, and neither could a build
 * whose crypto provider had quietly been linked against the host's libcrypto.
 */
import createBoot from '../build/tclboot.mjs';

let failures = 0;
const check = (name, ok, detail = '') => {
    console.log(`${ok ? ' ok ' : 'FAIL'}  ${name}${detail ? ` -- ${detail}` : ''}`);
    if (!ok) failures++;
};

const log = [];
globalThis.bootReport = (line) => log.push(line);
const Module = await createBoot({
    locateFile: (file) => new URL(`../build/${file}`, import.meta.url).pathname,
});
const evalTcl = async (script) => {
    await Module.ccall('boot_eval', 'number', ['string'], [script], { async: true });
    return log.at(-1);
};

check('the interpreter came up', Module.ccall('boot_init', 'number', [], []) === 0, log.at(-1));

/*
 * 0.1 and not 0.0. The stand-in this replaced provided 0.0, and that number is
 * not cosmetic: `taco_omemo`'s constructor reads it to decide whether to
 * advertise the OMEMO feature and whether to encrypt at all, so a build that
 * got the stub is a build that tells the network it does not do OMEMO.
 */
const version = await evalTcl('package require tackyomemo');
check('tackyomemo is the real extension, not the stand-in', version === 'ok 0.1', version);

const random = await evalTcl('string length [tacky::omemo::random 32]');
check('the CSPRNG answers', random === 'ok 32', random);

const profiles = await evalTcl(
    'list [tacky::omemo::profile_namespace legacy] [tacky::omemo::profile_namespace v2]',
);
check(
    'both deployed generations are named',
    profiles === 'ok eu.siacs.conversations.axolotl urn:xmpp:omemo:2',
    profiles,
);

/*
 * The handshake. Alice learns Bob's bundle, encrypts to it, and Bob decrypts
 * with his own account -- so the session is established from a pre-key message
 * the way it is against a real contact, not replayed from a fixture.
 *
 * Alice's own device list is set as well as Bob's, and it has to be: an OMEMO
 * message fans out to every device of both parties, so an account that does not
 * know its own devices answers `not_ready` rather than encrypting.
 */
const e2e = async (profile) =>
    evalTcl(`
    set A [tacky::omemo::new alice@example.test 1111 20 [clock seconds]]
    set B [tacky::omemo::new bob@example.test   2222 20 [clock seconds]]
    tacky::omemo::set_device_list $A alice@example.test ${profile} 1111
    tacky::omemo::set_device_list $A bob@example.test   ${profile} 2222
    tacky::omemo::set_bundle $A bob@example.test 2222 [tacky::omemo::bundle $B ${profile}]
    set out [tacky::omemo::encrypt $A ${profile} bob@example.test "the ratchet runs in a browser"]
    if {[dict get $out status] ne "ok"} { return "encrypt: $out" }
    set in [tacky::omemo::decrypt $B alice@example.test [dict get $out enc]]
    if {[dict get $in status] ne "ok"} { return "decrypt: $in" }
    set r [list [dict get $in plaintext] [string length [tacky::omemo::fingerprint $A]]]
    tacky::omemo::close $A; tacky::omemo::close $B
    set r
`);

for (const profile of ['legacy', 'v2']) {
    const out = await e2e(profile);
    check(
        `a ${profile} message survives the round trip`,
        out === 'ok {the ratchet runs in a browser} 64',
        out,
    );
}

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
