/*
 * Does the ratchet actually run under Emscripten?
 *
 * `tacky::omemo` was the last stub in this build, and the only one that had
 * to become real rather than become a browser API: a page has WebRTC and it
 * has `fetch`, and it has nothing at all that is a double ratchet.
 * Underneath this file are the Rust tacky-omemo and tacky-crypto (no
 * libomemo-c or LibreSSL since libtacky v1.0.0-alpha7), compiled for wasm32
 * and linked into the same binary as Tcl and SQLite, under the extension's
 * ratchet commands (tacky::omemo::ratchet).
 *
 * What is asserted is the whole X3DH handshake and one ratchet step, both ends
 * of it inside the one wasm heap: two stores with real keys, a bundle
 * published by one and consumed by the other, a payload sealed, its key
 * wrapped to it and unwrapped back, and an answer the other way. A stub could
 * pass none of it.
 */
// The build under test: build/, or TACKY_BUILD's (`make coverage` links its own).
const BUILD = new URL(process.env.TACKY_BUILD ? `file://${process.env.TACKY_BUILD.replace(/\/?$/, '/')}` : '../build/', import.meta.url);
const { default: createBoot } = await import(new URL('tclboot.mjs', BUILD).href);

let failures = 0;
const check = (name, ok, detail = '') => {
    console.log(`${ok ? ' ok ' : 'FAIL'}  ${name}${detail ? ` -- ${detail}` : ''}`);
    if (!ok) failures++;
};

const log = [];
globalThis.bootReport = (line) => log.push(line);
const Module = await createBoot({
    locateFile: (file) => new URL(file, BUILD).pathname,
});
const evalTcl = async (script) => {
    await Module.ccall('boot_eval', 'number', ['string'], [script], { async: true });
    return log.at(-1);
};

check('the interpreter came up', Module.ccall('boot_init', 'number', [], []) === 0, log.at(-1));

/*
 * Its own version and not 0.0. The stand-in this replaced provided 0.0, and
 * that number is not cosmetic: the client's omemo module reads it to decide
 * whether to advertise the OMEMO feature and whether to encrypt at all, so a
 * build that got the stub is a build that tells the network it does not do
 * OMEMO.
 */
const version = await evalTcl('package require tacky::omemo');
check('tacky::omemo is the real extension, not the stand-in', version === 'ok 0.2', version);

/*
 * The handshake. Alice starts a session from Bob's bundle (one of its
 * pre-keys), seals a payload and wraps its key; Bob accepts the pre-key
 * message with his own store -- so the session is established the way it is
 * against a real contact, not replayed from a fixture -- and opens the
 * payload. Then Bob answers, and Alice unwraps that: one ratchet step.
 */
const out = await evalTcl(`
    interp alias {} ratchet {} ::tacky::omemo::ratchet
    set A [ratchet store new]
    set B [ratchet store new]
    set bb [ratchet store bundle $B]
    set a [ratchet session initiate $A -identity [dict get $bb identity] \\
        -signed_prekey [dict get $bb signed_prekey] -prekey [lindex [dict get $bb prekeys] 0]]
    set sealed [ratchet payload seal [encoding convertto utf-8 "the ratchet runs in a browser"]]
    set wrapped [ratchet session encrypt_key $a $A [dict get $sealed key_material]]
    if {![dict get $wrapped prekey]} { return "not a pre-key message: $wrapped" }
    set accepted [ratchet session accept $B [dict get $wrapped bytes]]
    set b [dict get $accepted session]
    set plain [ratchet payload open [dict get $accepted key_material] [dict get $sealed iv] [dict get $sealed ciphertext]]
    set answer [ratchet session encrypt_key $b $B [encoding convertto utf-8 answered]]
    set back [ratchet session decrypt_key $a $A [dict get $answer bytes] [dict get $answer prekey]]
    set r [list [encoding convertfrom utf-8 $plain] [encoding convertfrom utf-8 [dict get $back key_material]] \\
        [string length [ratchet fingerprint [ratchet store identity $A]]]]
    ratchet session free $a; ratchet session free $b
    ratchet store free $A; ratchet store free $B
    set r
`);
check('a message survives the round trip, and its answer the way back', out === 'ok {the ratchet runs in a browser} answered 64', out);

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
