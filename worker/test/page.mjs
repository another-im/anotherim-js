/*
 * The worker script itself, web/tacky-worker.js, as the page sees it.
 *
 * test/host.mjs drives the wasm backend through the three globals the C host
 * reaches through, with the worker script left out. This suite runs that
 * script: it is imported as a Web Worker would load it, with `self` an
 * EventTarget the test dispatches the page's messages on and `postMessage`
 * a function that keeps what the worker posts. So what is under test is the
 * page's contract (the header of web/tacky-worker.js): `ready` and `stopped`,
 * frames both ways including the ones that arrive before the backend is up,
 * errors as frames, messages that are not frames, the file transfers, the
 * store it mounts (test/fake-opfs.mjs standing in for OPFS), and a reload
 * onto that store -- refused while another tab holds it, and the accounts
 * still there once it is let go.
 *
 * The worker imports `./tacky.mjs`, which `make web` stages beside it; here
 * a resolve hook (node's own module.register, no package) points that one
 * import at build/tacky.mjs -- or, for a worker imported with
 * `backend=wrap`, at test/backend-wrap.mjs, the real backend made to fail
 * where the worker has to say so (an interpreter that will not boot, a
 * module that will not load).
 */
import { register } from 'node:module';
import { LOCK } from '../web/store.js';
import { FakeLocks, FakeOPFS } from './fake-opfs.mjs';

let failures = 0;
const check = (name, ok, detail = '') => {
    console.log(`${ok ? ' ok ' : 'FAIL'}  ${name}${detail ? ` -- ${detail}` : ''}`);
    if (!ok) failures++;
};

// The build under test: build/, or TACKY_BUILD's (`make coverage` links its own).
const BUILD = new URL(process.env.TACKY_BUILD ? `file://${process.env.TACKY_BUILD.replace(/\/?$/, '/')}` : '../build/', import.meta.url);
const built = new URL('tacky.mjs', BUILD).href;
// A worker imported with `backend=wrap` gets test/backend-wrap.mjs instead,
// the real one behind it, for the failures the real one has no switch for.
const wrapped = `${new URL('./backend-wrap.mjs', import.meta.url).href}?built=${encodeURIComponent(built)}`;
register(`data:text/javascript,${encodeURIComponent(`
export async function resolve(specifier, context, next) {
    if (specifier === './tacky.mjs' && context.parentURL?.includes('/web/tacky-worker.js')) {
        const url = context.parentURL.includes('backend=wrap') ? ${JSON.stringify(wrapped)} : ${JSON.stringify(built)};
        return { url, shortCircuit: true };
    }
    return next(specifier, context);
}`)}`);
// The worker gives createTacky no locateFile, so the preloaded tree
// (tacky.data) is fetched by a relative name: beside the script in a browser,
// from the working directory under node.
process.chdir(BUILD.pathname);

// The browser around the worker: OPFS with sync access handles, and a lock
// manager, both the stand-ins test/store.mjs uses.
const fake = new FakeOPFS();
const locks = new FakeLocks();
Object.defineProperty(globalThis, 'navigator', {
    value: { storage: fake.storage, locks },
    configurable: true,
    writable: true,
});
globalThis.FileSystemSyncAccessHandle = function FileSystemSyncAccessHandle() {};
console.debug = () => {}; // the worker's progress notes

const encoder = new TextEncoder();
const lenpipe = (frame) => {
    const json = JSON.stringify(frame);
    return `${encoder.encode(json).length}\n${json}`;
};
const decode = (text) => JSON.parse(text.slice(text.indexOf('\n') + 1));

/*
 * One worker: a fresh global scope's worth of `self` and `postMessage`, and
 * the script imported anew (the query makes it a module of its own, as a new
 * Worker is). Every wait is bounded; silence is the failure that matters.
 */
let generation = 0;
async function startWorker({ wrap = false } = {}) {
    const posted = [];
    const waiters = [];
    const self = new EventTarget();
    globalThis.self = self;
    globalThis.postMessage = (msg, transfer) => {
        posted.push({ msg, transfer });
        for (const w of waiters.splice(0)) w();
    };
    const w = {
        posted,
        send: (data) => self.dispatchEvent(new MessageEvent('message', { data })),
        frame: (frame) => w.send({ type: 'frame', data: lenpipe(frame) }),
        frames: () => posted.filter((p) => p.msg?.type === 'frame').map((p) => p.msg.data),
        async until(want, ms = 15_000) {
            const deadline = Date.now() + ms;
            for (let seen = 0; ; ) {
                for (; seen < posted.length; seen++) if (want(posted[seen].msg, posted[seen])) return posted[seen];
                if (Date.now() > deadline) return null;
                await Promise.race([
                    new Promise((r) => waiters.push(r)),
                    new Promise((r) => setTimeout(r, 50)),
                ]);
            }
        },
        answer: (token, ms) => w.until((m) => m?.type === 'frame' && [ 'result', 'error' ].includes(decode(m.data)[0]) && decode(m.data)[1] === token, ms)
            .then((p) => (p ? decode(p.msg.data) : null)),
        file: (msg) => {
            w.send({ type: 'file', ...msg });
            return w.until((m) => m?.type === 'file' && m.id === msg.id, 5_000);
        },
        async stop() {
            w.send({ type: 'stop' });
            return w.until((m) => m?.type === 'stopped' || m?.type === 'fatal', 15_000);
        },
    };
    await import(`../web/tacky-worker.js?worker=${++generation}${wrap ? '&backend=wrap' : ''}`);
    return w;
}

// ---------------------------------------------------------------------------
console.log('  starting:');
let W = await startWorker();
// Synchronously after the import: the module is still being made.
const early = await W.file({ id: 'early', op: 'scratch', name: 'x' });
check('a file op before the backend is up answers with an error', early?.msg.error === 'the backend is not up yet', JSON.stringify(early?.msg));
W.frame(['account', 'list', {}, 1]);
const ready = await W.until((m) => m?.type === 'ready' || m?.type === 'fatal', 60_000);
check('the worker says ready', ready?.msg.type === 'ready', JSON.stringify(ready?.msg));
check('and nothing fatal on the way', !W.posted.some((p) => p.msg?.type === 'fatal'));
check('it mounted the OPFS store, with its marker', Boolean(fake.dir('anotherim-store')?.children.has('store.json')));
check('and on OPFS the commit is the durable point: acks need no 5 s sync', globalThis.tackyHostReceipt === false);
const first = await W.answer(1);
check('a request sent before ready is answered once the loop runs', JSON.stringify(first) === '["result",1,[]]', JSON.stringify(first));
check('and its answer comes after ready', W.posted.indexOf(ready) < W.posted.findIndex((p) => p.msg?.type === 'frame' && decode(p.msg.data)[1] === 1));

// ---------------------------------------------------------------------------
console.log('\n  the pipe:');
// `account.add` is a notify (ui/src/protocol/api.ts): no token, no answer,
// only the broadcast it causes.
W.frame(['account', 'add', { acc: 'browser@example.test' }]);
const event = await W.until((m) => m?.type === 'frame' && decode(m.data)[0] === 'event' && decode(m.data)[2] === 'Added');
check('a notify\'s event is posted as a frame', decode(event?.msg.data ?? '0\nnull')?.[3]?.acc === 'browser@example.test', JSON.stringify(event?.msg.data));

W.frame(['account', 'no_such_method', {}, 3]);
const unknown = await W.answer(3);
check('an unknown method is an error frame with its token', unknown?.[0] === 'error' && /no_such_method/.test(unknown?.[2]), JSON.stringify(unknown));
W.frame(['no_such_component', 'list', {}, 4]);
const nocomp = await W.answer(4);
check('so is an unknown component', nocomp?.[0] === 'error', JSON.stringify(nocomp));
W.frame(['account', 'list', {}, 5]);
const after = await W.answer(5);
check('a request after a failure is served as usual', JSON.stringify(after) === '["result",5,["browser@example.test"]]', JSON.stringify(after));

// A notify that fails: no token, so nothing comes back, and nothing breaks.
const before = W.frames().length;
W.frame(['account', 'no_such_notify', {}]);
W.frame(['account', 'list', {}, 6]);
const six = await W.answer(6);
check('a failed notify answers nothing and the next request is served', six?.[0] === 'result' &&
    W.frames().slice(before).every((t) => !/no_such_notify/.test(t)), JSON.stringify(W.frames().slice(before)));

// What is not a frame is not the backend's: dropped by the worker, unread.
W.send({ type: 'frame', data: 42 });
W.send({ type: 'frame' });
W.send({ type: 'no-such-type', data: lenpipe(['account', 'list', {}, 99]) });
W.send(null);
W.send('a string');
W.frame(['account', 'list', {}, 7]);
const seven = await W.answer(7);
check('messages that are not frames are ignored', seven?.[0] === 'result' && !W.posted.some((p) => p.msg?.type === 'fatal'), JSON.stringify(seven));
check('and the one that only looked like a frame was not delivered', (await W.answer(99, 300)) === null);

// Two frames in one message, and one frame across two.
const both = lenpipe(['account', 'list', {}, 8]) + lenpipe(['account', 'list', {}, 9]);
W.send({ type: 'frame', data: both });
const split = lenpipe(['account', 'list', {}, 10]);
W.send({ type: 'frame', data: split.slice(0, 3) });
W.send({ type: 'frame', data: split.slice(3) });
const [eight, nine, ten] = [await W.answer(8), await W.answer(9), await W.answer(10)];
check('two frames in one message are both answered', eight?.[0] === 'result' && nine?.[0] === 'result');
check('a frame split over two messages is answered', ten?.[0] === 'result', JSON.stringify(ten));
const misframed = W.frames().filter((text) => {
    const nl = text.indexOf('\n');
    return Number(text.slice(0, nl)) !== encoder.encode(text.slice(nl + 1)).length;
});
check('every frame posted carries its byte length', misframed.length === 0, misframed.slice(0, 1).join(''));

// ---------------------------------------------------------------------------
console.log('\n  files:');
{
    const bytes = new Uint8Array(70_000).map((_, i) => (i * 31) & 0xff);
    const put = await W.file({ id: 'p1', op: 'put', name: 'a b/../c.txt', data: bytes.buffer.slice(0) });
    check('put answers with a path in the transfer area', /^\/xfer\/\d+-c\.txt$/.test(put?.msg.path ?? ''), JSON.stringify(put?.msg));
    check('a name cannot climb out of it', !put?.msg.path?.slice('/xfer/'.length).includes('/'));
    const took = await W.file({ id: 't1', op: 'take', path: put?.msg.path });
    const back = took?.msg.data ? new Uint8Array(took.msg.data) : null;
    check('take gives the bytes back', back?.length === bytes.length && back.every((v, i) => v === bytes[i]), String(took?.msg.error ?? back?.length));
    check('as a transferred buffer', took?.transfer?.[0] === took?.msg.data);
    const again = await W.file({ id: 't2', op: 'take', path: put?.msg.path });
    check('and the file is gone after it', typeof again?.msg.error === 'string' && !again.msg.data, JSON.stringify(again?.msg));

    // A name in any script keeps its letters.
    const cyr = await W.file({ id: 'c1', op: 'put', name: 'Фото отпуска.png', data: new Uint8Array([7]).buffer });
    check('a Cyrillic name keeps its letters', /^\/xfer\/\d+-Фото отпуска\.png$/.test(cyr?.msg.path ?? ''), JSON.stringify(cyr?.msg));
    const cyrBack = await W.file({ id: 'c2', op: 'take', path: cyr?.msg.path });
    check('and take finds it there', cyrBack?.msg.data?.byteLength === 1, JSON.stringify(cyrBack?.msg.error));
    const unsafe = await W.file({ id: 'c3', op: 'scratch', name: 'a\u202e<b>|c?.txt. ' });
    check('only what a name may not hold goes', /^\/xfer\/\d+-abc\.txt$/.test(unsafe?.msg.path ?? ''), JSON.stringify(unsafe?.msg));
    const long = await W.file({ id: 'c4', op: 'scratch', name: `${'Ж'.repeat(300)}.jpeg` });
    const longName = (long?.msg.path ?? '').replace(/^\/xfer\/\d+-/, '');
    check('a long name is cut in bytes on a letter, keeping the extension',
        new TextEncoder().encode(longName).length <= 200 && longName.endsWith('Ж.jpeg'), longName.length);

    const scratch = await W.file({ id: 's1', op: 'scratch', name: 'backup.tar' });
    check('scratch names a fresh path', /^\/xfer\/\d+-backup\.tar$/.test(scratch?.msg.path ?? '') && scratch.msg.path !== put?.msg.path, JSON.stringify(scratch?.msg));
    const unwritten = await W.file({ id: 's2', op: 'take', path: scratch?.msg.path });
    check('which nothing has written yet', typeof unwritten?.msg.error === 'string');

    const put2 = await W.file({ id: 'p2', op: 'put', name: 'restore.db', data: new Uint8Array([1, 2, 3]).buffer });
    const dropped = await W.file({ id: 'd1', op: 'drop', path: put2?.msg.path });
    check('drop removes what put left', dropped?.msg.error === undefined &&
        typeof (await W.file({ id: 'd2', op: 'take', path: put2?.msg.path }))?.msg.error === 'string', JSON.stringify(dropped?.msg));
    const twice = await W.file({ id: 'd3', op: 'drop', path: put2?.msg.path });
    check('and dropping it twice is not an error', twice?.msg.error === undefined, JSON.stringify(twice?.msg));

    const outside = await W.file({ id: 'o1', op: 'take', path: '/store/config/accounts.db' });
    check('take refuses a path outside the transfer area', outside?.msg.error === 'not a transfer path', JSON.stringify(outside?.msg));
    const outsideDrop = await W.file({ id: 'o2', op: 'drop', path: '/store/config/accounts.db' });
    check('so does drop', outsideDrop?.msg.error === 'not a transfer path', JSON.stringify(outsideDrop?.msg));
    // A prefix test once let `..` through, and Emscripten resolves it: take
    // would have read a store file and then unlinked it.
    const escape = await W.file({ id: 'e1', op: 'take', path: '/xfer/../store/config/accounts.db' });
    check('take refuses a path that climbs out of /xfer', escape?.msg.error === 'not a transfer path' && !escape.msg.data, JSON.stringify(escape?.msg));
    const escapeDrop = await W.file({ id: 'e2', op: 'drop', path: '/xfer/../store/config/accounts.db' });
    check('so does drop', escapeDrop?.msg.error === 'not a transfer path', JSON.stringify(escapeDrop?.msg));
    const nested = await W.file({ id: 'e3', op: 'take', path: '/xfer/a/b' });
    check('and a path below /xfer that put never named', nested?.msg.error === 'not a transfer path', JSON.stringify(nested?.msg));
    check('a missing file is said in words, not "[object Object]"', typeof again?.msg.error === 'string' && again.msg.error !== '[object Object]', JSON.stringify(again?.msg));
    const bad = await W.file({ id: 'b1', op: 'chmod', path: '/xfer/x' });
    check('an unknown file op is an error', bad?.msg.error === 'unknown file op chmod', JSON.stringify(bad?.msg));
    check('every answer carries the id it was asked with', ['p1', 't1', 't2', 's1', 'o1', 'b1'].every((id) => W.posted.some((p) => p.msg?.type === 'file' && p.msg.id === id)));

    // A sealed `file <Transfer>`'s file (-transfer-sealed): read from the
    // backend's cache attachments, a `.part` written into its data's.
    const sealedOut = await W.file({ id: 'r1', op: 'read', path: '/store/config/accounts.db' });
    check('read refuses a path outside the cache attachments', sealedOut?.msg.error === 'not a sealed transfer path' && !sealedOut.msg.data, JSON.stringify(sealedOut?.msg));
    const sealedUp = await W.file({ id: 'r2', op: 'read', path: '/store/cache/attachments/../../config/accounts.db' });
    check('and one that climbs out of them', sealedUp?.msg.error === 'not a sealed transfer path', JSON.stringify(sealedUp?.msg));
    const sealedMissing = await W.file({ id: 'r3', op: 'read', path: '/store/cache/attachments/upload/none.mxc' });
    check('a missing staged file is said in words', typeof sealedMissing?.msg.error === 'string' && sealedMissing.msg.error !== 'not a sealed transfer path', JSON.stringify(sealedMissing?.msg));
    const notPart = await W.file({ id: 'w1', op: 'write', path: '/store/data/attachments/x.db', data: new Uint8Array([1]).buffer });
    check('write refuses anything but a .part', notPart?.msg.error === 'not a sealed transfer path', JSON.stringify(notPart?.msg));
    const dbPart = await W.file({ id: 'w2', op: 'write', path: '/store/data/accounts.db.part', data: new Uint8Array([1]).buffer });
    check('or a .part outside the data attachments', dbPart?.msg.error === 'not a sealed transfer path', JSON.stringify(dbPart?.msg));
    const cachePart = await W.file({ id: 'w3', op: 'write', path: '/store/cache/attachments/upload/1.part', data: new Uint8Array([1]).buffer });
    check('or into the cache, which only the backend writes', cachePart?.msg.error === 'not a sealed transfer path', JSON.stringify(cachePart?.msg));
    // A Delta Chat mail by link lands in the cache, where libtacky makes its folder first (chatmail.tcl FetchNext): none here.
    const mail = await W.file({ id: 'w4', op: 'write', path: '/store/cache/attachments/chatmail-in/chatmail-1-1.pgp', data: new Uint8Array([1]).buffer });
    check('but a mail by link has its place there', !!mail && mail.msg.error !== 'not a sealed transfer path', JSON.stringify(mail?.msg));
    const mailDb = await W.file({ id: 'w5', op: 'write', path: '/store/cache/attachments/chatmail-in/x.db', data: new Uint8Array([1]).buffer });
    check('and nothing else does', mailDb?.msg.error === 'not a sealed transfer path', JSON.stringify(mailDb?.msg));
}

// ---------------------------------------------------------------------------
console.log('\n  stopping, and a reload:');
const stopped = await W.stop();
check('stop ends in stopped', stopped?.msg.type === 'stopped', JSON.stringify(stopped?.msg));

// The old worker's lock is still held (its page has not gone): the new one
// waits LOCK_WAIT_MS for it, then gives up with a fatal the page can name.
W = await startWorker();
const busy = await W.until((m) => m?.type === 'ready' || m?.type === 'fatal', 20_000);
check('a second tab gets a fatal, not ready', busy?.msg.type === 'fatal', JSON.stringify(busy?.msg));
check('with the code that says the store is busy', busy?.msg.code === 'store-busy', JSON.stringify(busy?.msg));
check('and answers no frame', (await W.answer(1, 300)) === null && W.frames().length === 0);

// The old page goes: its handles close and its lock is let go.
fake.closeAll();
locks.release(LOCK);
W = await startWorker();
const again = await W.until((m) => m?.type === 'ready' || m?.type === 'fatal', 60_000);
check('the reload comes up on the same store', again?.msg.type === 'ready', JSON.stringify(again?.msg));
W.frame(['account', 'list', {}, 1]);
const kept = await W.answer(1);
check('and the account added before it is still there', JSON.stringify(kept) === '["result",1,["browser@example.test"]]', JSON.stringify(kept));
check('and it stops cleanly too', (await W.stop())?.msg.type === 'stopped');


// ---------------------------------------------------------------------------
console.log('\n  when the backend cannot start:');
// From here on a browser with no durable storage at all (a private window):
// no OPFS, no IndexedDB, no lock manager, so every worker below runs on a
// memory store and none waits for another's.
globalThis.navigator = {};
const settled = (W) => W.until((m) => m?.type === 'ready' || m?.type === 'fatal', 60_000);
const failing = (step, line) => ({
    wrap(Module) {
        const ccall = Module.ccall;
        Module.ccall = (name, ...rest) => {
            if (name === 'tacky_start') failing.args = rest[2]?.[0];
            if (name !== step) return ccall.call(Module, name, ...rest);
            globalThis.tackyReport(`FAIL ${line}`);
            return 1;
        };
        return Module;
    },
});
{
    globalThis.tackyTestBackend = failing('tacky_boot', 'the interpreter would not start');
    W = await startWorker({ wrap: true });
    const fatal = await settled(W);
    check('an interpreter that cannot boot is a fatal with the backend\'s words', fatal?.msg.type === 'fatal' && fatal.msg.message === 'the interpreter would not start', JSON.stringify(fatal?.msg));
    check('and nothing after it: no ready, no frames', (await W.until((m) => m?.type !== 'fatal', 300)) === null);

    globalThis.tackyTestBackend = failing('tacky_start', 'the backend would not start');
    W = await startWorker({ wrap: true });
    const fatal2 = await settled(W);
    check('a backend that cannot start is a fatal too, never ready', fatal2?.msg.type === 'fatal' && fatal2.msg.message === 'the backend would not start' && !W.posted.some((p) => p.msg?.type === 'ready'), JSON.stringify(fatal2?.msg));
    check('with no store behind it the backend was started transient', /^-transient 1 /.test(failing.args ?? ''), String(failing.args));

    for (const [thrown, said] of [[new Error('no wasm here'), 'no wasm here'], ['no wasm either', 'no wasm either']]) {
        globalThis.tackyTestBackend = { create: () => { throw thrown; } };
        W = await startWorker({ wrap: true });
        const fatal3 = await settled(W);
        check(`a module that cannot be made is a fatal saying "${said}"`, fatal3?.msg.type === 'fatal' && fatal3.msg.message === said, JSON.stringify(fatal3?.msg));
    }
    delete globalThis.tackyTestBackend;

    // A store that is there but will not open: not busy, and said so.
    const brokenFake = new FakeOPFS();
    brokenFake.root.getDirectoryHandle = async () => ({
        entries: async function* () {
            throw Object.assign(new Error('the disk is gone'), { name: 'UnknownError' });
        },
    });
    globalThis.navigator = { storage: brokenFake.storage };
    W = await startWorker();
    const fatal4 = await settled(W);
    check('a store that will not open is a fatal naming the store', fatal4?.msg.type === 'fatal' && fatal4.msg.code === undefined &&
        fatal4.msg.message === 'the message store could not be opened: the disk is gone', JSON.stringify(fatal4?.msg));
    globalThis.navigator = {};
}

console.log('\n  a memory store, and a filesystem that throws what is not an Error:');
{
    globalThis.tackyTestBackend = {
        wrap(Module) {
            const writeFile = Module.FS.writeFile;
            Module.FS.writeFile = (path, ...rest) => {
                if (String(path).startsWith('/xfer/')) throw 'the transfer area is full';
                return writeFile.call(Module.FS, path, ...rest);
            };
            return Module;
        },
    };
    W = await startWorker({ wrap: true });
    const up = await settled(W);
    delete globalThis.tackyTestBackend;
    check('without durable storage the worker still comes up', up?.msg.type === 'ready', JSON.stringify(up?.msg));
    W.frame(['account', 'list', {}, 1]);
    const listed = await W.answer(1);
    check('on an empty store of its own', JSON.stringify(listed) === '["result",1,[]]', JSON.stringify(listed));
    const put = await W.file({ id: 'm1', op: 'put', name: 'x', data: new Uint8Array([1]).buffer });
    check('a thrown string is the error\'s text', put?.msg.error === 'the transfer area is full', JSON.stringify(put?.msg));
    check('and it stops cleanly', (await W.stop())?.msg.type === 'stopped');
}

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
