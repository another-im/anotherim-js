/*
 * A gateway's web app laid out from Telegram's viewport (#245), in Chromium:
 * `make webapp-viewport-smoke` (CHROME=... names the browser; the build
 * image has chromium).
 *
 * The UI's real chrome page (apphost.html from a fresh `vite build`) runs as
 * the Android shell's AppHostActivity runs it: Chromium, a phone's window, and
 * an `AppHostNative` link stood in for by a script that answers the chrome's
 * `ready` with the init a web app's opener sends. Its frame holds
 * make apphost-seal's probe page (src-tauri/tests/apphost-web, `mode=friendly`)
 * over https, which sets --tg-viewport-height and --tg-viewport-stable-height
 * from viewport_changed as telegram-web-app.js does and lays an element out
 * from each; on our main button's press it reports what it got. Checked:
 *
 * - the chrome fills the window and the frame fills the chrome under its
 *   header and button bar (never a frame's 150 px default);
 * - the stable height told is the frame's, the sheet is expanded, and the
 *   two custom properties lay out to the heights told;
 * - after the window shrinks (a keyboard that resizes the window, a
 *   rotation) the page is told the smaller frame, stable.
 *
 * Make apphost-seal checks the same probe in WebKitGTK, whose broadway
 * display gives a window no real size; this is where the sizes are real.
 *
 *    CHROME=/path/to/chromium node tools/smoke-webapp-viewport.mjs [OUT]
 */
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, normalize, resolve } from 'node:path';

const here = resolve(new URL('..', import.meta.url).pathname);
const out = resolve(process.argv[2] ?? join(here, 'build/webapp-viewport'));
const chrome = process.env.CHROME ?? 'chromium';

let failures = 0;
const check = (name, ok, detail = '') => {
    console.log(`${ok ? ' ok ' : 'FAIL'}  ${name}${detail ? ` -- ${detail}` : ''}`);
    if (!ok) failures++;
};

function waitForLine(stream, re, ms) {
    return new Promise((ok, fail) => {
        let buf = '';
        const timer = setTimeout(() => fail(new Error(`no match for ${re} in ${ms}ms:\n${buf}`)), ms);
        stream.setEncoding('utf8');
        stream.on('data', (chunk) => {
            buf += chunk;
            const m = buf.match(re);
            if (m) {
                clearTimeout(timer);
                ok(m);
            }
        });
    });
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };

/** The built UI on loopback http, as the shell serves its bundle: no policy header but the page's own <meta>. */
function serve(root) {
    const server = createServer(async (req, res) => {
        const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '');
        try {
            const body = await readFile(join(root, path));
            res.writeHead(200, { 'Content-Type': TYPES[extname(path)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
            res.end(body);
        } catch {
            res.writeHead(404).end();
        }
    });
    return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok(server)));
}

const INIT = {
    t: 'init',
    name: 'Probe bot',
    icon: '',
    sender: 'Probe bot',
    source: '',
    labels: { close: 'Close', menu: 'Menu', source: '', from: '127.0.0.1', failed: '', attach: '' },
    web: { bridge: 'telegram', data: true, sameOrigin: false, theme: { bg_color: '#123456' } },
};

/** AppHostNative in the chrome page alone: the chrome's posts kept, its `ready` answered with the init. */
const NATIVE = `(() => {
    if (!location.pathname.endsWith('/apphost.html')) return;
    const posted = [];
    const port = {
        onmessage: null,
        postMessage(m) {
            posted.push(m);
            let o = null;
            try { o = JSON.parse(m); } catch (e) {}
            if (o && o.t === 'ready') setTimeout(() => port.onmessage && port.onmessage({ data: ${JSON.stringify(JSON.stringify(INIT))} }), 0);
        },
    };
    Object.defineProperty(window, '__posted', { value: posted });
    Object.defineProperty(window, 'AppHostNative', { value: port });
})();`;

const CHROME_EL = "document.querySelector('aim-apphost-chrome')";
const PRESS = `(async () => {
    for (let i = 0; i < 100; i++) {
        const b = ${CHROME_EL}?.shadowRoot?.querySelector('button.web-button.main');
        if (b && b.textContent.trim() === 'Go') { b.click(); return true; }
        await new Promise((r) => setTimeout(r, 50));
    }
    return false;
})()`;
const REPORT = `(async () => {
    for (let i = 0; i < 100; i++) {
        const m = window.__posted.map((p) => JSON.parse(p)).find((p) => p.t === 'web-data');
        if (m) return JSON.parse(m.data);
        await new Promise((r) => setTimeout(r, 50));
    }
    return null;
})()`;
const LAYOUT = `(() => {
    const c = ${CHROME_EL};
    const f = c.shadowRoot.querySelector('iframe');
    const r = (e) => { const b = e.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, height: b.height }; };
    return { inner: innerHeight, chrome: r(c), frame: r(f) };
})()`;

const children = [];
const profile = await mkdtemp(join(tmpdir(), 'anotherim-webapp-viewport-'));
try {
    execFileSync('npx', ['vite', 'build', '--outDir', join(out, 'ui-dist'), '--emptyOutDir'], { cwd: join(here, 'ui'), stdio: ['ignore', 'ignore', 'inherit'] });
    const ui = await serve(join(out, 'ui-dist'));
    const uiPort = ui.address().port;

    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1',
        '-keyout', join(out, 'web.key'), '-out', join(out, 'web.pem')], { stdio: 'ignore' });
    const web = spawn('python3', [join(here, 'tools/apphost-web-server.py'), join(here, 'src-tauri/tests/apphost-web'), join(out, 'web.pem'), join(out, 'web.key')], { stdio: ['ignore', 'pipe', 'inherit'] });
    children.push(web);
    const [, webPort] = await waitForLine(web.stdout, /^(\d+)$/m, 10_000);

    const browser = spawn(chrome, ['--headless=new', '--disable-gpu', '--no-sandbox', '--ignore-certificate-errors', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], {
        stdio: ['ignore', 'ignore', 'pipe'],
    });
    children.push(browser);
    const [, wsUrl] = await waitForLine(browser.stderr, /DevTools listening on (ws:\S+)/, 30_000);
    const ws = new WebSocket(wsUrl);
    await new Promise((ok, fail) => {
        ws.addEventListener('open', ok, { once: true });
        ws.addEventListener('error', () => fail(new Error('could not attach to the browser')), { once: true });
    });
    let nextId = 0;
    const pending = new Map();
    ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(ev.data);
        const waiter = msg.id !== undefined && pending.get(msg.id);
        if (!waiter) return;
        pending.delete(msg.id);
        if (msg.error) waiter.fail(new Error(msg.error.message));
        else waiter.ok(msg.result);
    });
    const send = (method, params = {}, sessionId) =>
        new Promise((ok, fail) => {
            const id = ++nextId;
            const timer = setTimeout(() => {
                pending.delete(id);
                fail(new Error(`${method} did not answer`));
            }, 30_000);
            pending.set(id, { ok: (v) => (clearTimeout(timer), ok(v)), fail: (e) => (clearTimeout(timer), fail(e)) });
            ws.send(JSON.stringify({ id, method, params, sessionId }));
        });
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    console.log(`# ${(await send('Browser.getVersion')).product}`);

    const frame = `https://127.0.0.1:${webPort}/app.html?mode=friendly#tgWebAppData=x&tgWebAppVersion=8.0`;
    const page = `http://127.0.0.1:${uiPort}/apphost.html?kind=web&label=app-1&frame=${encodeURIComponent(frame)}`;
    const phone = { width: 412, height: 915, deviceScaleFactor: 2.5, mobile: true };

    for (const [name, shrinkTo] of [['phone', 0], ['phone, the window shrunk by a keyboard', 615]]) {
        const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
        const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
        const run = async (expression) => {
            const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
            if (exceptionDetails) throw new Error(`${name}: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
            return result.value;
        };
        await send('Page.enable', {}, sessionId);
        await send('Emulation.setDeviceMetricsOverride', phone, sessionId);
        await send('Page.addScriptToEvaluateOnNewDocument', { source: NATIVE }, sessionId);
        await send('Page.navigate', { url: page }, sessionId);
        await run(`(async () => { for (let i = 0; i < 200 && ${CHROME_EL}?.getAttribute('data-frame') !== 'ready'; i++) await new Promise((r) => setTimeout(r, 50)); })()`);
        await sleep(500);
        if (shrinkTo) {
            await send('Emulation.setDeviceMetricsOverride', { ...phone, height: shrinkTo }, sessionId);
            await sleep(600);
        }
        check(`${name}: our main button pressed`, await run(PRESS));
        const got = await run(REPORT);
        const lay = await run(LAYOUT);
        if (!got) {
            check(`${name}: the page reported`, false);
            continue;
        }
        const near = (a, b) => Math.abs(a - b) <= 1;
        const want = shrinkTo || phone.height;
        check(`${name}: the chrome is the window`, near(lay.inner, want) && near(lay.chrome.top, 0) && near(lay.chrome.bottom, want), JSON.stringify(lay));
        check(`${name}: the frame fills the chrome under the header and the bar`, lay.frame.height > want - 160 && lay.frame.height > 150, JSON.stringify(lay.frame));
        check(`${name}: the page's window is the frame`, near(got.inner, lay.frame.height), `${got.inner} vs ${lay.frame.height}`);
        check(`${name}: expanded, and told stable at the frame's height`, got.viewport?.is_expanded === true && got.stable?.is_state_stable === true && near(got.stable.height, got.inner), JSON.stringify({ viewport: got.viewport, stable: got.stable, inner: got.inner }));
        check(`${name}: --tg-viewport-height lays out to the height told`, near(got.laid, got.viewport?.height ?? -9), `${got.laid}`);
        check(`${name}: --tg-viewport-stable-height lays out to the frame`, near(got.laid_stable, got.inner), `${got.laid_stable}`);
        await send('Target.closeTarget', { targetId });
    }
    ws.close();
    ui.close();
} catch (err) {
    console.error(err);
    failures++;
} finally {
    for (const c of children) c.kill();
    await rm(profile, { recursive: true, force: true });
}
console.log(failures ? `webapp-viewport-smoke: ${failures} failed` : 'webapp-viewport-smoke: passed');
process.exit(failures ? 1 : 0);
