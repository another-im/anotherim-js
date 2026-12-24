/*
 * The host wiring: Tacky's JSON protocol in and out of the wasm backend over
 * the pipe a Web Worker will use.
 *
 * Node has no Worker here and needs none. `postMessage` is not what is under
 * test -- the three globals below are exactly what worker/web/tacky-worker.js
 * installs, so this drives the same code the page does with the last hop
 * replaced by a function call. What *is* under test is everything that hop
 * cannot fake: lenpipe reassembly in C, the pulled queue, dispatch from a Tcl
 * event, and the emit sink coming back out framed.
 */
// The build under test: build/, or TACKY_BUILD's (`make coverage` links its own).
const BUILD = new URL(process.env.TACKY_BUILD ? `file://${process.env.TACKY_BUILD.replace(/\/?$/, '/')}` : '../build/', import.meta.url);
const { default: createTacky } = await import(new URL('tacky.mjs', BUILD).href);
const { startFakeXmpp, selfSigned, signedBy } = await import('./fake-xmpp.mjs');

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
    locateFile: (file) => new URL(file, BUILD).pathname,
});
const call = (fn, types = [], args = []) => Module.ccall(fn, 'number', types, args);

// The frame E2EE glue's way in (web/frames.js): the transform linked and
// exported with the heap and its allocator; no fn or ctx is a dropped frame.
check('tacky_wasm_frame_transform, _malloc, _free and HEAPU8 are exported',
    typeof Module._tacky_wasm_frame_transform === 'function' && typeof Module._malloc === 'function'
        && typeof Module._free === 'function' && Module.HEAPU8 instanceof Uint8Array);
check('a frame with no transform context is dropped (-1)', Module._tacky_wasm_frame_transform(0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 0, 0, 0) === -1);
// A context the module does not hold (never issued, or released since a
// call left while the page still had a frame queued) is dropped before
// anything is read through it; so is any fn but the cryptor's transform.
{
    const buf = Module._malloc(64);
    const out = Module._malloc(256);
    check('a frame under a context not held, or another fn, is dropped (-1)',
        Module._tacky_wasm_frame_transform(1, buf, 0, 0, 1, 1, 0, 0, 0, buf, 8, out, 256) === -1
            && Module._tacky_wasm_frame_transform(1, 4096, 1, 0, 1, 1, 0, 0, 0, buf, 8, out, 256) === -1);
    Module._free(buf);
    Module._free(out);
}

// The store the worker mounts says who acks (src/tacky.c, tacky_host_receipt):
// this one is not IDBFS, so the commit is the durable point.
globalThis.tackyHostReceipt = false;
check('the interpreter and the embed script came up', call('tacky_boot') === 0, notes.at(-1));
check('a store that is not IDBFS acks on the commit, not on the 5 s sync (iOS catch-up replay)', notes.includes('ok receipt commit'), notes.join(' | '));

/*
 * Transient, which is what the worker itself starts with when there is no
 * IDBFS mount (web/tacky-worker.js) -- node has none. The store is a temp
 * file the sqlite3 package writes in MEMFS and drops on destroy, and the
 * persistence loop's sync answers true at once, so the acks are released on
 * its timer as they would be in a private window (src/tacky.c says why).
 */
check('the backend started', call('tacky_start', ['string'], ['-transient 1 -media remote']) === 0, notes.at(-1));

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
 * `-media remote` took: a call's peer connection is the page's here, and
 * `audio engine` is how the page learns it. This is also the one place the
 * calls module is exercised at all in this build -- the answer proves taco
 * accepted the option and that the audio component is up to report it.
 */
send(['audio', 'engine', {}, 7]);
const engine = await until((f) => f[0] === 'result' && f[1] === 7);
check('the media engine is the remote one', engine?.[2] === 'remote', JSON.stringify(engine));

/*
 * The LiveKit client is in (src/tacky.c registers it where the backend's
 * build carries it, tacky_build.h): a voice channel's call signals to its
 * SFU from here. `library version` asks the binding, so its protocols name
 * livekit only once tacky::livekit loads.
 */
send(['library', 'version', {}, 8]);
const lib = await until((f) => (f[0] === 'result' || f[0] === 'error') && f[1] === 8);
check('the LiveKit client is in the browser build', Array.isArray(lib?.[2]?.protocols) && lib[2].protocols.includes('livekit'), JSON.stringify(lib));
// And MatrixRTC over it (src/tacky.c registers tacky::matrixrtc): without
// it every MatrixRTC join was refused, "this build has no MatrixRTC".
check('MatrixRTC is in the browser build', Array.isArray(lib?.[2]?.protocols) && lib[2].protocols.includes('matrixrtc'), JSON.stringify(lib));
// OTR and Telegram's secret chats too, as on the desktop (src/tacky.c).
check('OTR is in the browser build', Array.isArray(lib?.[2]?.protocols) && lib[2].protocols.includes('otr'), JSON.stringify(lib));
check('MTProto secret chats are in the browser build', Array.isArray(lib?.[2]?.protocols) && lib[2].protocols.includes('mtproto'), JSON.stringify(lib));
// And Olm (src/tacky.c registers tacky::olm where the build carries it):
// the matrix module's device, so it is not inert here.
for (const p of ['openpgp', 'chatmail']) check(`${p} is in the browser build`, Array.isArray(lib?.[2]?.protocols) && lib[2].protocols.includes(p), JSON.stringify(lib));
check('Olm is in the browser build', Array.isArray(lib?.[2]?.protocols) && lib[2].protocols.includes('olm'), JSON.stringify(lib));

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
 * (libtacky's docs/using.md, "Requests, replies, events"). A browser tab is not a Qt process: an unanswered token is
 * a promise that never settles, and the UI's Backend times out and calls it a
 * backend bug. So an error has to come back as a frame.
 */
send(['account', 'no_such_method', {}, 3]);
const failed = await until((f) => f[0] === 'error' && f[1] === 3);
check('an unknown method answers with an error, not silence', failed !== null, JSON.stringify(failed));

/*
 * A lone surrogate. The page can send "\ud800" --
 * JSON.stringify escapes it, the Tcl parser makes it the character -- and
 * the error echoes the name back. Tcl keeps the character as ED A0 80, which
 * the page's decoder reads as three U+FFFD: nine bytes where a header that
 * counted Tcl's bytes said three, and the reader misframes everything after.
 * Every frame's header has to be the byte length of what the page decodes.
 */
send(['account', 'no_such_\ud800', {}, 8]);
const lone = await until((f) => f[0] === 'error' && f[1] === 8);
check('a lone surrogate echoed back arrives as a frame', lone !== null, JSON.stringify(lone));
const misframed = frames.filter((text) => {
    const nl = text.indexOf('\n');
    return Number(text.slice(0, nl)) !== encoder.encode(text.slice(nl + 1)).length;
});
check('every frame\'s length is the byte length the page reads', misframed.length === 0, misframed.slice(0, 1).join(''));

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
 * Enabling an account, which is where the client is actually built.
 *
 * Not the shape of a *degradation*: `taco_mam`'s constructor
 * asks for eight random bytes to tag its queries with, and that call lives in
 * the `tackyomemo` extension because that is where the crypto library already was;
 * a stub that refused all of `tackyomemo` would refuse those too, so no account could
 * be enabled at all and the failure would arrive as an OMEMO stack trace from a
 * client that had not begun to connect.
 *
 * `tackyomemo` is compiled now (test/omemo.mjs runs the ratchet), so nothing here
 * is degraded and the assertion means the plainer thing it says: a client is
 * built, it reports what it is doing about the connection, and no module went
 * missing on the way. The `tackyomemo` check stays because the failure it caught
 * was never really about OMEMO -- it was about one module's constructor taking
 * the whole client down, and the next extension to be stubbed or to fail its
 * init will do it the same way.
 */
/*
 * The page's HTTP, as a worker has it and node does not. Before it dials, the
 * browser driver looks the domain's WebSocket endpoint up in its XEP-0156
 * host-meta through XMLHttpRequest (emscripten_async_wget2_data), and falls
 * back to the conventional URL when there is no answer. example.test does not
 * resolve, so this one fails every request the way a worker's would -- after
 * the call returns, status 0 -- and keeps the URLs it was asked for.
 */
const fetched = [];
globalThis.XMLHttpRequest = class {
    status = 0;
    statusText = '';
    response = null;
    open(method, url) {
        fetched.push(`${method} ${url}`);
    }
    setRequestHeader() {}
    send() {
        setTimeout(() => this.onerror?.({}), 0);
    }
    abort() {
        this.onabort?.({});
    }
};

send(['account', 'add', { acc: 'user@example.test', password: 'secret', enabled: '1' }, 10]);
await until((f) => f[0] === 'result' && f[1] === 10);
// A notify, not a request: `account.enable` answers no token, which is what
// ui/src/protocol/api.ts documents and what the Qt client does too. An error
// in it reaches bgerror, so `notes` is where a failure would show up.
send(['account', 'enable', { acc: 'user@example.test' }]);

/*
 * And it dials.
 *
 * `taco`'s connection module configures the session with a host and a port,
 * because every host before this one dialled TCP; a page cannot open a TCP
 * socket, so the browser driver turns the domain into
 * `wss://<domain>/xmpp-websocket` -- the conventional path, until an account
 * can carry a URL of its own or XEP-0156 discovery can find one.
 *
 * example.test does not resolve, so what is asserted is the *attempt*: the
 * client reaches the transport and reports a connection state. It then retries
 * on the usual backoff, which is what it should do with a server it cannot
 * reach.
 */
const dialing = await until((f) => f[0] === 'event' && f[1] === 'conn', 20_000);
check('a client is built, and no module took it down on the way',
    !notes.some((n) => n.includes('tackyomemo')), notes.filter((n) => n.includes('tackyomemo')).join(' | '));
check('and it reaches the transport and dials', dialing !== null, JSON.stringify(dialing));
check('having asked the domain\'s host-meta for its endpoint first',
    fetched.includes('GET https://example.test/.well-known/host-meta'), fetched.join(' | '));

/*
 * No MLS in the browser: libtacky 1.3 and 1.4 have none (parked for 1.5), so a
 * request of its old `mls` module is refused, never left unanswered.
 */
send(['mls', 'available', { acc: 'user@example.test' }, 20]);
const mlsOn = await until((f) => (f[0] === 'result' || f[0] === 'error') && f[1] === 20);
check('the browser build carries no MLS', mlsOn?.[0] === 'error', JSON.stringify(mlsOn));

/*
 * A Matrix device in the browser, as megolm/0 makes one (libtacky's
 * docs/protocol/megolm-0.md §2, §10). An account on a server that lists a
 * Matrix gateway (test/fake-xmpp.mjs: a WebSocket XMPP server, its PEP and
 * the gateway behind it) signs in over wss://, the matrix module makes its
 * device with tacky::olm and publishes it in the account's own node
 * https://ns.another.im/megolm/0: one item whose id is the device id, its
 * Matrix device keys signed by the device's own Ed25519 key and a fallback
 * key signed by it. The gateway is found by disco and given nothing of the
 * device (no matrix-e2e/0 <device/> or <keys-upload/>); `matrix own_keys`
 * then names that device, as the app's Megolm chats ask it.
 */
const fake = await startFakeXmpp({ user: 'juliet', password: 'balcony' });
send(['account', 'add', { acc: 'juliet@example.test', password: 'balcony', websocket_url: fake.url, enabled: '1' }, 30]);
await until((f) => f[0] === 'result' && f[1] === 30);
send(['account', 'enable', { acc: 'juliet@example.test' }]);
const textIn = (xml, name) => {
    const m = xml?.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`));
    return m ? m[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&') : null;
};
const parseJson = (t) => { try { return t ? JSON.parse(t) : null; } catch { return null; } };
const published = await (async () => {
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
        for (const [id, body] of fake.pep.items) if (/<device[\s>]/.test(body)) return { id, body };
        await new Promise((r) => setTimeout(r, 100));
    }
    return null;
})();
const askedGateway = fake.seen.some((x) => /to=['"]mx\.example\.test['"]/.test(x) && x.includes('http://jabber.org/protocol/disco#info'));
check('a Matrix device publishes its item in the account\'s own node from the browser, the gateway found by disco and given nothing of it',
    !!published && askedGateway && fake.gateway.devices.length === 0 && fake.gateway.uploads.length === 0,
    published ? `item ${published.id}; gateway asked: ${askedGateway}; registrations ${fake.gateway.devices.length}, uploads ${fake.gateway.uploads.length}`
        : `no item; the client's last stanzas: ${fake.seen.slice(-4).join(' ').slice(0, 600)}`);
const dkeys = parseJson(textIn(published?.body, 'keys'));
const devAttr = published?.body.match(/<device\s[^>]*\bid=['"]([^'"]*)['"]/)?.[1];
check('its device keys name that device and @juliet:example.test',
    !!dkeys && dkeys.device_id === published.id && devAttr === published.id && dkeys.user_id === '@juliet:example.test'
        && JSON.stringify(dkeys.algorithms) === JSON.stringify(['m.olm.v1.curve25519-aes-sha2', 'm.megolm.v1.aes-sha2']),
    JSON.stringify(dkeys)?.slice(0, 300));
check('and are signed by the device\'s own Ed25519 key', !!dkeys && selfSigned(dkeys));
const fallback = parseJson(textIn(published?.body, 'fallback')) ?? {};
const [fbId, fbKey] = Object.entries(fallback)[0] ?? [];
check('a fallback key goes with them, signed by that key',
    !!fbKey && String(fbId).startsWith('signed_curve25519:') && fbKey.fallback === true
        && signedBy(fbKey, '@juliet:example.test', `ed25519:${dkeys?.device_id}`, dkeys?.keys?.[`ed25519:${dkeys?.device_id}`]),
    `${Object.keys(fallback).join(',') || 'none'}`);
send(['matrix', 'own_keys', { acc: 'juliet@example.test' }, 31]);
const own = await until((f) => (f[0] === 'result' || f[0] === 'error') && f[1] === 31);
check('matrix own_keys names the device, its user and its keys',
    own?.[0] === 'result' && own[2]?.device_id === published?.id && own[2]?.mxid === '@juliet:example.test'
        && own[2]?.ed25519 === dkeys?.keys?.[`ed25519:${dkeys?.device_id}`],
    JSON.stringify(own));
send(['account', 'disable', { acc: 'juliet@example.test' }]);
await fake.close();

/* A clean stop: the loop leaves `vwait`, having destroyed the backend. */
globalThis.tackyStopRequested = true;
const stopped = await Promise.race([
    running.then(() => 'returned'),
    new Promise((r) => setTimeout(() => r('hung'), 10_000)),
]);
check('the loop stops when asked', stopped === 'returned', String(stopped));

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
