/*
 * Does Matrix's end-to-end encryption run under Emscripten?
 *
 * `tacky::olm` (libtacky's ext/olm over the Rust tacky-olm, vodozemac) is
 * what the matrix module's device is made of: without it the module is
 * inert in the browser, and a MUX channel on Megolm reads "Needs Matrix
 * encryption.". What is asserted here is each engine doing real work inside
 * the one wasm heap, both ends of it: a device's identity and a signature
 * that verifies, one-time keys, an Olm session from a one-time key and an
 * answer back, a Megolm session shared and read from its key, a SAS whose
 * two ends agree, and the cross-signing keypairs. Then the protocol package
 * over it: device keys signed and checked as the gateway checks them.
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

const version = await evalTcl('package require tacky::olm');
check('tacky::olm is the real extension', version === 'ok 0.1', version);
const built = await evalTcl('package require tacky::core::build; ::tacky::core::build::has olm');
check('the build says it carries Olm', built === 'ok 1', built);

/*
 * Identity and signing. A signature over the device's bytes verifies under
 * its Ed25519 key, and over other bytes it does not.
 */
const ident = await evalTcl(`
    interp alias {} olm {} ::tacky::olm
    set A [olm account new]
    set B [olm account new]
    set idA [olm account identity $A]
    set idB [olm account identity $B]
    set msg [encoding convertto utf-8 {{"device_id":"WEBDEVICE"}}]
    set sig [olm account sign $A $msg]
    list [string length [dict get $idA ed25519]] [string length [dict get $idA curve25519]] \\
        [expr {$idA ne $idB}] [olm verify [dict get $idA ed25519] $msg $sig] \\
        [catch {olm verify [dict get $idA ed25519] [string range $msg 1 end] $sig}]
`);
check('an identity is two 43-character keys, and two accounts differ', ident === 'ok 43 43 1 1 1', ident);
check('a signature verifies over its bytes and over no others', ident?.endsWith(' 1 1'), ident);

/*
 * Olm: Alice opens a session on one of Bob's one-time keys and writes; Bob
 * takes the pre-key message up and reads it; Bob answers, and Alice reads
 * that. Both sides name one session.
 */
const olmRun = await evalTcl(`
    olm account generate_one_time_keys $B 2
    set otks [olm account one_time_keys $B]
    olm account mark_published $B
    set toB [olm session outbound $A [dict get $idB curve25519] [lindex $otks 1]]
    set m1 [olm session encrypt $toB [encoding convertto utf-8 "from the web, été"]]
    set in [olm session inbound $B [dict get $idA curve25519] [dict get $m1 body]]
    set fromA [dict get $in session]
    set r1 [encoding convertfrom utf-8 [dict get $in plaintext]]
    set m2 [olm session encrypt $fromA [encoding convertto utf-8 back]]
    set r2 [encoding convertfrom utf-8 [olm session decrypt $toB [dict get $m2 type] [dict get $m2 body]]]
    list [llength $otks] [dict get $m1 type] [expr {$r1 eq "from the web, été"}] [dict get $m2 type] $r2 \\
        [expr {[olm session id $toB] eq [olm session id $fromA]}]
`);
check('an Olm session from a one-time key carries a pre-key message and its answer', olmRun === 'ok 4 0 1 1 back 1', olmRun);

/*
 * Megolm: a room's outbound session, its key handed over, two messages read
 * on the other side at their indices; an export from index 1 does not read
 * index 0.
 */
const megolm = await evalTcl(`
    set G [olm group new]
    set key [olm group session_key $G]
    set c0 [olm group encrypt $G [encoding convertto utf-8 one]]
    set c1 [olm group encrypt $G [encoding convertto utf-8 two]]
    set I [olm inbound new $key]
    set d0 [olm inbound decrypt $I $c0]
    set d1 [olm inbound decrypt $I $c1]
    set late [olm inbound import [olm inbound export $I 1]]
    list [expr {[olm inbound id $I] eq [olm group id $G]}] [dict get $d0 plaintext] [dict get $d0 index] \\
        [dict get $d1 plaintext] [dict get $d1 index] [catch {olm inbound decrypt $late $c0}] \\
        [dict get [olm inbound decrypt $late $c1] plaintext]
`);
check('a Megolm session is read from its key, at each index, and an export only from its own', megolm === 'ok 1 one 0 two 1 1 two', megolm);

/* SAS: two ends, each with the other's key, derive the same bytes and MACs. */
const sas = await evalTcl(`
    set S1 [olm sas new]
    set S2 [olm sas new]
    olm sas establish $S1 [olm sas public_key $S2]
    olm sas establish $S2 [olm sas public_key $S1]
    set info [encoding convertto utf-8 MATRIX_KEY_VERIFICATION_SAS|web]
    set mac [olm sas mac $S1 [encoding convertto utf-8 key] [encoding convertto utf-8 info]]
    list [expr {[olm sas bytes $S1 $info] eq [olm sas bytes $S2 $info]}] \\
        [olm sas verify_mac $S2 [encoding convertto utf-8 key] [encoding convertto utf-8 info] $mac]
`);
check('a SAS agrees on both ends and its MAC verifies', sas === 'ok 1 1', sas);

/* The cross-signing keypairs: one from a seed signs, and verifies. */
const kp = await evalTcl(`
    set seed [::tacky::crypto::random 32]
    set K [olm keypair from_seed $seed]
    set pub [olm keypair public $K]
    set ksig [olm keypair sign $K $msg]
    list [expr {[olm keypair public [olm keypair from_seed $seed]] eq $pub}] [olm verify $pub $msg $ksig]
`);
check('a keypair from a seed is that seed\'s, and its signature verifies', kp === 'ok 1 1', kp);

/*
 * The protocol package over the binding: this device's keys as the gateway
 * receives them, signed, and checked the way the gateway checks them.
 */
const dk = await evalTcl(`
    package require tacky::xmpp::matrix
    set dev [::tacky::xmpp::matrix::device_id]
    set keys [::tacky::xmpp::matrix::device_keys $A @juliet:example.test $dev]
    ::tacky::xmpp::matrix::check_device_keys $keys @juliet:example.test $dev
    list [string length $dev] [expr {[catch {::tacky::xmpp::matrix::check_device_keys $keys @juliet:example.test OTHER}] == 1}]
`);
check('device keys made in the browser are signed and check out, for that device only', /^ok \d+ 1$/.test(dk ?? ''), dk);

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
