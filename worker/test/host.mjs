/*
 * The host wiring: Tacky's JSON protocol in and out of the wasm backend over
 * the pipe a Web Worker will use.
 *
 * Node has no Worker here and needs none. `postMessage` is not what is under
 * test -- the three globals below are exactly what ui/public/tacky/tacky-worker.js
 * installs, so this drives the same code the page does with the last hop
 * replaced by a function call. What *is* under test is everything that hop
 * cannot fake: lenpipe reassembly in C, the pulled queue, dispatch from a Tcl
 * event, and the emit sink coming back out framed.
 */
import createTacky from '../build/tacky.mjs';

let failures = 0;
const check = (name, ok, detail = '') => {
    console.log(`${ok ? ' ok ' : 'FAIL'}  ${name}${detail ? ` -- ${detail}` : ''}`);
    if (!ok) failures++;
};

// The worker's side of the pipe, in three globals the C host reaches through.
const inbox = [];
globalThis.tackyInbox = inbox;
const frames = [];
const waiters = [];
globalThis.tackyOutbox = (text) => {
    frames.push(text);
    for (const w of waiters.splice(0)) w();
};
const notes = [];
globalThis.tackyReport = (line) => {
    notes.push(line);
    console.log('   [tacky]', line);
};

const encoder = new TextEncoder();
const send = (frame) => {
    const json = JSON.stringify(frame);
    inbox.push(`${encoder.encode(json).length}\n${json}`);
};

/*
 * Wait until `want` matches something that has arrived, or give up.
 *
 * Every wait here is bounded, because the interesting failure of this wiring
 * is silence -- a frame that never reaches Tcl, or an answer that never comes
 * back -- and a test that hangs reports that as a timeout in CI rather than as
 * a failed assertion here.
 */
const decode = (text) => JSON.parse(text.slice(text.indexOf('\n') + 1));
async function until(want, ms = 10_000) {
    const deadline = Date.now() + ms;
    for (let seen = 0; ; ) {
        for (; seen < frames.length; seen++) {
            const parsed = decode(frames[seen]);
            if (want(parsed)) return parsed;
        }
        if (Date.now() > deadline) return null;
        await Promise.race([
            new Promise((r) => waiters.push(r)),
            new Promise((r) => setTimeout(r, 50)),
        ]);
    }
}

const Module = await createTacky({
    locateFile: (file) => new URL(`../build/${file}`, import.meta.url).pathname,
});
const call = (fn, types = [], args = []) => Module.ccall(fn, 'number', types, args);

check('the interpreter and the embed script came up', call('tacky_boot') === 0, notes.at(-1));

/*
 * Transient, which for a browser means the store never touches a file. That is
 * a placeholder rather than a decision: persistence is an IDBFS mount and an
 * explicit FS.syncfs, and until that exists a reload is a fresh account list.
 */
check('the backend started', call('tacky_start', ['string'], ['-transient 1']) === 0, notes.at(-1));

// Asyncify: this unwinds the C stack and returns a promise that settles when
// the loop ends. Deliberately not awaited -- the loop is the point.
const running = Module.ccall('tacky_run', 'number', [], [], { async: true });
check('the event loop is running', notes.includes('ok running'), notes.at(-1));

/*
 * A request and its answer, which is the whole contract: a token in, the same
 * token back. `account list` because it is answerable with no network and no
 * accounts, so a failure here is the pipe and nothing else.
 */
send(['account', 'list', {}, 1]);
const empty = await until((f) => f[0] === 'result' && f[1] === 1);
check('a request gets its token back', empty !== null, JSON.stringify(empty));
check('and the answer is an empty account list', JSON.stringify(empty?.[2]) === '[]', JSON.stringify(empty));

/*
 * A request that changes something, and the broadcast it causes. The event is
 * the direction the mock transport cannot really exercise: nothing asked for
 * it, and it has to arrive anyway.
 */
send(['account', 'add', { acc: 'browser@example.test' }]);
const added = await until((f) => f[0] === 'event' && f[1] === 'account' && f[2] === 'Added');
check('an unsolicited event arrives', added !== null, JSON.stringify(added));
check('it names the account', added?.[3]?.acc === 'browser@example.test', JSON.stringify(added?.[3]));

send(['account', 'list', {}, 2]);
const listed = await until((f) => f[0] === 'result' && f[1] === 2);
check(
    'the backend kept it',
    JSON.stringify(listed?.[2]) === '["browser@example.test"]',
    JSON.stringify(listed),
);

/*
 * Every token must be answered, including one the backend cannot serve
 * (PROJECT.md §4.5). A browser tab is not a Qt process: an unanswered token is
 * a promise that never settles, and the UI's Backend times out and calls it a
 * backend bug. So an error has to come back as a frame.
 */
send(['account', 'no_such_method', {}, 3]);
const failed = await until((f) => f[0] === 'error' && f[1] === 3);
check('an unknown method answers with an error, not silence', failed !== null, JSON.stringify(failed));

/*
 * Framing, on purpose. The page posts whole frames, but nothing in the
 * contract promises one frame per message: the reader in src/tacky.c
 * reassembles across chunk boundaries, and this is the only place that is
 * exercised.
 */
const json = JSON.stringify(['account', 'list', {}, 4]);
const split = `${encoder.encode(json).length}\n${json}`;
inbox.push(split.slice(0, 5), split.slice(5));
const reassembled = await until((f) => f[0] === 'result' && f[1] === 4);
check('a frame split across two posts is reassembled', reassembled !== null, JSON.stringify(reassembled));

// Two frames in one post, the other way the boundaries can fall.
const both = [5, 6].map((t) => {
    const s = JSON.stringify(['account', 'list', {}, t]);
    return `${encoder.encode(s).length}\n${s}`;
}).join('');
inbox.push(both);
const five = await until((f) => f[0] === 'result' && f[1] === 5);
const six = await until((f) => f[0] === 'result' && f[1] === 6);
check('two frames in one post are both delivered', five !== null && six !== null);

/*
 * Enabling an account, which is where the client is actually built -- and the
 * one thing a stubbed build gets wrong in a way that looks like something
 * else. `taco_mam`'s constructor asks for eight random bytes to tag its
 * queries with, and that call lives in the `aomemo` extension because that is
 * where the crypto library already was. A stub that refused all of `aomemo`
 * refused those too, so no account could be enabled at all and the failure
 * arrived as an OMEMO stack trace from a client that had not begun to connect.
 *
 * What is asserted is the shape of the degradation: the client comes up, says
 * what it is doing about the connection, and OMEMO is simply not there.
 */
send(['account', 'add', { acc: 'user@example.test', password: 'secret', enabled: '1' }, 10]);
await until((f) => f[0] === 'result' && f[1] === 10);
send(['account', 'enable', { acc: 'user@example.test' }, 11]);
const enabled = await until((f) => (f[0] === 'result' || f[0] === 'error') && f[1] === 11);

check(
    'a client is built without OMEMO rather than dying on it',
    !JSON.stringify(enabled).includes('aomemo'),
    JSON.stringify(enabled),
);

/*
 * And it gets all the way to the transport before it stops -- on the one thing
 * that is genuinely still missing, said in those words.
 *
 * `taco`'s connection module configures the session with a host and a port,
 * because every host before this one dialled TCP. The browser driver has a
 * WebSocket and nothing else, and `axs::configure` already takes a `-url` for
 * it; what does not exist yet is anywhere for an account to keep one. So this
 * is not a bug to fix here, it is the next piece of work, and the assertion
 * exists to say when it has been done.
 */
check(
    'and stops at the endpoint, which is the next piece of work',
    String(enabled?.[2]).includes('can only connect over WebSocket'),
    JSON.stringify(enabled?.[2]),
);

/* A clean stop: the loop leaves `vwait`, having destroyed the backend. */
globalThis.tackyStopRequested = true;
const stopped = await Promise.race([
    running.then(() => 'returned'),
    new Promise((r) => setTimeout(() => r('hung'), 10_000)),
]);
check('the loop stops when asked', stopped === 'returned', String(stopped));

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
