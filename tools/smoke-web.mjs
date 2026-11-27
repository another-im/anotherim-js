/*
 * Load dist/web in a real browser and check that the backend answers.
 *
 * Everything else about the worker is already tested without one:
 * worker/test/host.mjs drives the wasm host over the same three globals a
 * worker installs, and ui/test/worker-transport.test.ts drives the page's half
 * against a stand-in. What neither can reach is the forty lines in between --
 * `dist/web/tacky/tacky-worker.js`, module-worker loading, and whether the
 * Emscripten output finds its `.wasm` and `.data` where the build put them.
 * Those only exist in a browser, so this uses one.
 *
 * The assertion is deliberately about the finished page rather than about
 * anything internal: if the shell has rendered, `Backend.start()` resolved
 * (the worker said `ready`), and `Store.begin()` completed -- which is two
 * request/response round trips, `storage.status` and `account.list`, through
 * postMessage, lenpipe, the pulled queue and Tcl's event loop and back.
 *
 * Chromium over the DevTools protocol, with no automation library: one
 * WebSocket and three commands is less to keep working than a dependency.
 */
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = process.argv[2] ?? 'dist/web';
const chrome = process.env.CHROME ?? 'chromium';

let failures = 0;
const check = (name, ok, detail = '') => {
    console.log(`${ok ? ' ok ' : 'FAIL'}  ${name}${detail ? ` -- ${detail}` : ''}`);
    if (!ok) failures++;
};

const children = [];
const profile = await mkdtemp(join(tmpdir(), 'anotherim-smoke-'));
async function cleanup() {
    // Each child waited for: a browser still dying writes into its profile
    // while it is removed (ENOTEMPTY), more so with a store in OPFS there.
    await Promise.all(children.map((c) => new Promise((resolve) => {
        if (c.exitCode !== null || c.signalCode !== null) return resolve();
        c.once('exit', resolve);
        c.kill('SIGKILL');
    })));
    await rm(profile, { recursive: true, force: true, maxRetries: 5 });
}

/** Wait for a line on a stream, or give up. */
function waitForLine(stream, re, ms) {
    return new Promise((resolve, reject) => {
        let buf = '';
        const timer = setTimeout(() => reject(new Error(`no match for ${re} in ${ms}ms:\n${buf}`)), ms);
        stream.setEncoding('utf8');
        stream.on('data', (chunk) => {
            buf += chunk;
            const m = buf.match(re);
            if (m) {
                clearTimeout(timer);
                resolve(m);
            }
        });
    });
}

try {
    // Port 0: the server picks a free one and says which on its first line, so
    // two runs of this cannot collide. One did, and the loser failed with a
    // bind error that looked nothing like the thing under test.
    // SMOKE_URL=http://127.0.0.1:8080/ checks a deployment instead (the
    // nginx container of `make web-up`, say: its MIME types and headers
    // are what this is about), and no server is started here.
    let pageUrl = process.env.SMOKE_URL;
    if (!pageUrl) {
        const server = spawn('python3', ['tools/serve.py', root, '0'], { stdio: ['ignore', 'pipe', 'inherit'] });
        children.push(server);
        const [, port] = await waitForLine(server.stdout, /serving .* at http:\/\/localhost:(\d+)\//, 10_000);
        pageUrl = `http://localhost:${port}/`;
    }

    /*
     * `--remote-debugging-port=0` makes chromium pick a free one and announce
     * it on stderr, which is the only way to run two of these at once without
     * inventing a lock.
     */
    const browser = spawn(chrome, [
        '--headless=new',
        '--disable-gpu',
        '--no-sandbox',
        '--remote-debugging-port=0',
        `--user-data-dir=${profile}`,
        'about:blank',
    ], { stdio: ['ignore', 'ignore', 'pipe'] });
    children.push(browser);
    const [, wsUrl] = await waitForLine(browser.stderr, /DevTools listening on (ws:\S+)/, 30_000);

    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
        ws.addEventListener('open', resolve, { once: true });
        ws.addEventListener('error', () => reject(new Error('could not attach to the browser')), { once: true });
    });

    let nextId = 0;
    const pending = new Map();
    const events = [];
    ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(ev.data);
        if (msg.id === undefined) {
            for (const e of events.splice(0)) e(msg);
            return;
        }
        const waiter = pending.get(msg.id);
        if (!waiter) return;
        pending.delete(msg.id);
        if (msg.error) waiter.reject(new Error(msg.error.message));
        else waiter.resolve(msg.result);
    });
    const send = (method, params = {}, sessionId) =>
        new Promise((resolve, reject) => {
            const id = ++nextId;
            // Bounded, because a command the browser simply never answers is a
            // real outcome here and must fail the run rather than stall it.
            const timer = setTimeout(() => {
                pending.delete(id);
                reject(new Error(`${method} did not answer`));
            }, 30_000);
            pending.set(id, {
                resolve: (v) => { clearTimeout(timer); resolve(v); },
                reject: (e) => { clearTimeout(timer); reject(e); },
            });
            ws.send(JSON.stringify({ id, method, params, sessionId }));
        });
    /* Resolve once an event named `method` has been seen. */
    const waitFor = (method, ms) =>
        new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error(`${method} never fired`)), ms);
            const watch = (msg) => {
                if (msg.method === method) {
                    clearTimeout(timer);
                    resolve(msg);
                } else {
                    events.push(watch);
                }
            };
            events.push(watch);
        });

    /*
     * Attached to a blank page and navigated afterwards, rather than opening
     * the URL outright: evaluating in a context that is still being replaced
     * fails with "Execution context was destroyed", and waiting for the load
     * event is the only reliable way to know the context is the page's own.
     */
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    await send('Page.enable', {}, sessionId);
    /*
     * The page's own requests, recorded. It is how the backend is identified
     * below: attaching to the worker target and asking it where it came from
     * looked tidier and hangs -- a module worker's session answers no
     * `Runtime.evaluate` until it is auto-attached, which is a lot of protocol
     * for a question the network log already answers.
     */
    const requested = [];
    events.push(function watch(msg) {
        if (msg.method === 'Network.requestWillBeSent') requested.push(msg.params.request.url);
        events.push(watch);
    });
    await send('Network.enable', {}, sessionId);
    const loaded = waitFor('Page.loadEventFired', 60_000);
    await send('Page.navigate', { url: pageUrl }, sessionId);
    await loaded;

    /*
     * Poll from inside the page rather than sleeping out here: the wasm is
     * 10MB to fetch and compile before the backend has even started, and a
     * fixed wait long enough for a cold cache is a long wait every time.
     *
     * The state waited for is the storage gate *clearing*. The shell renders
     * immediately, showing "Opening your message store" until `storage.status`
     * answers -- so "something rendered" is true before the backend has said a
     * word, and an earlier version of this check passed on exactly that.
     */
    const { result } = await send('Runtime.evaluate', {
        awaitPromise: true,
        returnByValue: true,
        expression: `(async () => {
            const deadline = Date.now() + 180000;
            let last = '';
            for (;;) {
                const body = document.body.textContent ?? '';
                if (body.includes('failed to start')) return { state: 'failed', body };
                const root = document.querySelector('aim-app-shell')?.shadowRoot;
                last = root?.textContent ?? '';
                if (root && !root.querySelector('.gate')) {
                    return { state: 'ready', body: last };
                }
                if (Date.now() > deadline) return { state: 'timeout', body: last || body };
                await new Promise((r) => setTimeout(r, 250));
            }
        })()`,
    }, sessionId);

    const outcome = result.value;
    check('the backend answers the page', outcome.state === 'ready',
        `${outcome.state}: ${String(outcome.body).replace(/\s+/g, ' ').trim().slice(0, 200)}`);

    /*
     * And it is the wasm backend answering. A page that silently fell back to
     * the in-page mock would clear the gate just as well, which is the one way
     * the check above can pass while proving nothing.
     */
    const worker = requested.filter((u) => u.includes('/tacky/'));
    check('and it is the wasm one, in a worker',
        worker.some((u) => new URL(u).pathname.endsWith('/tacky/tacky-worker.js')),
        worker.join(' ') || requested.join(' '));
    // Chromium has RTCRtpScriptTransform: the worker is told the page can put
    // an SFU call's frames through it (frame E2EE, ui/src/protocol/frame-e2ee.ts),
    // and its frame glue (frames.js) is served beside it.
    const frames = await fetch(new URL('tacky/frames.js', pageUrl)).then((r) => r.status);
    check('the worker is started with frame E2EE (fe), its frames.js served',
        worker.some((u) => new URL(u).pathname.endsWith('/tacky/tacky-worker.js') && new URL(u).searchParams.has('fe')) && frames === 200,
        `${worker.join(' ')} frames.js ${frames}`);

    // A browser tab's OAuth sign-in comes back to /oauth/callback, the
    // static page that hands the URL to the tab (public/oauth/callback.html).
    const callback = await fetch(new URL('oauth/callback?code=c&state=s', pageUrl)).then(async (r) => [r.status, await r.text()]);
    check('the OAuth callback page is served at /oauth/callback', callback[0] === 200 && callback[1].includes('/oauth/callback.js'), String(callback[0]));

    /*
     * The store is one tab's (worker/web/store.js): its OPFS handles and its
     * Web Lock are held by the backend above. A second tab must say so and
     * stop -- not open a second backend over the same files, and not hang on
     * "Opening your message store" either. In the browser rather than in
     * node, because the lock and the handles' exclusivity are the browser's.
     */
    const second = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId: s2 } = await send('Target.attachToTarget', { targetId: second.targetId, flatten: true });
    await send('Page.enable', {}, s2);
    const loaded2 = waitFor('Page.loadEventFired', 60_000);
    await send('Page.navigate', { url: pageUrl }, s2);
    await loaded2;
    const { result: tab2 } = await send('Runtime.evaluate', {
        awaitPromise: true,
        returnByValue: true,
        expression: `(async () => {
            const deadline = Date.now() + 60000;
            for (;;) {
                const body = document.body.textContent ?? '';
                if (body.includes('another tab') || body.includes('failed to start')) return body;
                const root = document.querySelector('aim-app-shell')?.shadowRoot;
                // Opened is a rendered shell past its gate; an empty one has
                // not rendered yet (the refusal comes after the lock's wait).
                const text = (root?.textContent ?? '').trim();
                if (root && text && !root.querySelector('.gate')) return 'it opened: ' + text.slice(0, 200);
                if (Date.now() > deadline) return 'timeout';
                await new Promise((r) => setTimeout(r, 250));
            }
        })()`,
    }, s2);
    check('a second tab is refused, naming the first',
        String(tab2.value).includes('already open in another tab'),
        String(tab2.value).replace(/\s+/g, ' ').trim().slice(0, 200));
} catch (err) {
    check('the smoke run completed', false, err instanceof Error ? err.message : String(err));
} finally {
    await cleanup();
}

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
