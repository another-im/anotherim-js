/*
 * The one that matters: does the browser build actually connect?
 *
 * Everything below `tacky::session::connect` here is real -- SCRAM-SHA-256
 * over a real WebSocket, a real resource bind, real XEP-0198 -- and all of it
 * runs inside the wasm module: Tcl's event loop, the core (tacky-core, an
 * XMPP account on a tacky::core handle, the way connection.tcl holds one),
 * the session driver in tacky-xmpp/src/browser under it, and the ack gate
 * that waits for the host's `durable` (LOCALSTORE.md §4).
 *
 * The peer is tacky-xmpp's own `FakePeer`, spawned by this test on loopback
 * (ROBOTS.md 8: never an installed server). It is the same peer the desktop
 * runner's tests use, which is the point: one peer, two drivers, so a
 * difference between them is a difference in the driver rather than in what
 * it was tested against.
 */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import createBoot from '../build/tclboot.mjs';

let failures = 0;
const check = (name, ok, detail = '') => {
    console.log(`${ok ? ' ok ' : 'FAIL'}  ${name}${detail ? ` -- ${detail}` : ''}`);
    if (!ok) failures++;
};

// ---- the peer ----------------------------------------------------------

// Where the Makefile built it: its own target/ here, or $CARGO_TARGET_DIR's
// when the caller keeps every build tree out of the checkout.
const peerBin = process.env.FAKEPEER ?? new URL('../peer/target/debug/fakepeer', import.meta.url).pathname;
const peer = spawn(peerBin, {
    stdio: ['pipe', 'pipe', 'inherit'],
});
const lines = createInterface({ input: peer.stdout });
// Everything the peer saw, so the send path can be asserted from its end
// rather than only from ours.
const seen = [];
const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('the peer never said where it was')), 15000);
    lines.on('line', (line) => {
        if (line.startsWith('url ')) {
            clearTimeout(timer);
            resolve(line.slice(4).trim());
            return;
        }
        seen.push(line);
    });
    peer.on('exit', (code) => reject(new Error(`the peer exited with ${code}`)));
});
console.log(`  peer at ${url}`);

// ---- the client --------------------------------------------------------

const log = [];
globalThis.bootReport = (line) => log.push(line);

const Module = await createBoot({
    locateFile: (file) => new URL(`../build/${file}`, import.meta.url).pathname,
});
// Asyncify: a script containing `vwait` hands the thread back to JavaScript and
// finishes later, so every eval is awaited. A plain `ccall` would return a
// pending Promise and the test would race ahead of the interpreter.
const evalTcl = async (script) => {
    await Module.ccall('boot_eval', 'number', ['string'], [script], { async: true });
    return log.at(-1);
};

check('the interpreter came up', Module.ccall('boot_init', 'number', [], []) === 0, log.at(-1));
check('package require taco', (await evalTcl('package require taco')).startsWith('ok '), log.at(-1));

/*
 * The session, driven directly rather than through `taco_type`: this is a test
 * of the connection layer (tacky::session, the commands conn calls), and
 * going through the whole client would mean a failure anywhere in 39,000
 * lines of Tcl reported as "did not connect".
 */
const script = `
    set ::events {}
    set ::done ""

    proc onev {h ev} {
        lappend ::events $ev
        set type [dict get $ev type]
        if {$type in {ready auth_error disconnected}} {
            set ::done $type
        }
    }

    # No store handle: the core defers the <a/> for an inbound stanza until
    # the host says durable (LOCALSTORE.md 4), which the worker's sync loop
    # and the client say for themselves; here the test says it below.
    set ::h [tacky::session::open -command onev]
    tacky::session::configure $::h -domain example.test -url ${url} \\
        -username me -password secret -resource browser
    tacky::session::connect $::h

    after 20000 {if {$::done eq ""} {set ::done timeout}}
    vwait ::done
    set ::done
`;
const outcome = await evalTcl(script);
check('the stream became ready', outcome === 'ok ready', outcome);

const states = await evalTcl(
    'join [lmap e $::events {dict get $e type}] " "',
);
console.log(`  events: ${states.replace(/^ok /, '')}`);

const jid = await evalTcl(
    'set r ""; foreach e $::events {if {[dict get $e type] eq "ready"} {set r [dict get $e jid]}}; set r',
);
check('it bound the JID we asked for', jid === 'ok me@example.test/browser', jid);

const status = await evalTcl('tacky::session::status $::h');
check('status says connected and ready', /state connected/.test(status) && /ready 1/.test(status), status);
check('the stream is managed (XEP-0198)', /sm_enabled 1/.test(status), status);
// The receipt the worker's persistence loop gives after a sync (src/tacky.c,
// tacky_persist_loop): every account on the session's core releases what it
// deferred. Accepted on a live session, and not an error on one with nothing
// deferred.
const durable = await evalTcl('tacky::session::durable $::h');
check('durable is accepted by the session', durable === 'ok ', durable);

/*
 * A round trip. The peer echoes nothing, so what is asserted is the send path:
 * the stanza is serialised, framed as its own WebSocket text frame (RFC 7395
 * allows exactly one element per frame) and tracked by stream management until
 * the peer's `<a/>` clears it.
 */
// `attrs` is a flat dict in the node shape xmppnode defines
// ({tag message ns {} attrs {id 12} body {} tail {} children {}}), not a list
// of pairs -- the list-of-pairs form is the JSON one, a layer further down.
const sent = await evalTcl(`
    tacky::session::send $::h [dict create tag message ns jabber:client \
        attrs {to you@example.test type chat id m1} body {} tail {} \
        children [list [dict create tag body ns jabber:client attrs {} \
            body hello tail {} children {}]]]
`);
check('the send was accepted', sent.startsWith('ok '), sent);
// Let the peer answer <r/> with <a/>; the runner clears the unacked queue then.
const drained = await evalTcl(`
    set ::done ""
    after 3000 {set ::done tick}
    vwait ::done
    dict get [tacky::session::status $::h] unacked
`);
check('the sent stanza was acknowledged', drained === 'ok 0', drained);

// From the peer's side, which is the half that cannot be faked by a stanza
// that was never sent.
check('the peer authenticated us', seen.includes('authenticated'), seen.join(' | '));
const got = seen.find((l) => l.startsWith('stanza ') && l.includes('hello'));
check('the peer received the message', Boolean(got), seen.join(' | '));
if (got) console.log(`  peer saw: ${got.slice(7)}`);

await evalTcl('tacky::session::close $::h; tacky::session::destroy $::h');

peer.stdin.end();
peer.kill();
await once(peer, 'exit').catch(() => undefined);

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
