/*
 * The interface scale in Chromium: `make scale-smoke` (CHROME=... names the
 * browser; the build image has none, so this runs where one is).
 *
 * The scale (ui/src/state/scale.ts) is `zoom` on <html>, and Chromium -- the
 * Android WebView's engine, and Chrome's -- scales viewport units with it, so
 * the shell at 100dvh was a quarter taller than the window at 125% and the
 * composer went under its bottom edge (the user, 2026-10-01: "when selecting
 * 125% interface ui, the input bar is not visible"), where WebKitGTK, which
 * tools/smoke-webkit.py checks the same way, reads 100dvh as the window. So
 * each step, at a desktop and a phone width, over the mock build (build/ui-mock):
 *
 * - the shell is the window, no taller and no wider, and the page does not
 *   scroll;
 * - the composer and its field sit inside it, along the bottom;
 * - a menu opened by a real right-click opens at the pointer, and one opened
 *   in the corner is pushed back inside the window.
 *
 * Everything is measured in window pixels (rects, innerHeight, clientX),
 * which is what the zoom draws to. Chromium over the DevTools protocol with
 * no library, as tools/smoke-web.mjs does.
 *
 *    CHROME=/path/to/chromium node tools/smoke-scale.mjs [build/ui-mock]
 */
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = process.argv[2] ?? 'build/ui-mock';
const chrome = process.env.CHROME ?? 'chromium';

let failures = 0;
const check = (name, ok, detail = '') => {
    console.log(`${ok ? ' ok ' : 'FAIL'}  ${name}${detail ? ` -- ${detail}` : ''}`);
    if (!ok) failures++;
};

const children = [];
const profile = await mkdtemp(join(tmpdir(), 'anotherim-scale-'));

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

const SHELL = "document.querySelector('aim-app-shell').shadowRoot";
const LIST = `${SHELL}.querySelector('aim-chat-list').shadowRoot`;
const OVERLAYS = `${SHELL}.querySelector('aim-overlays').shadowRoot`;
const COMPOSER = `${SHELL}.querySelector('aim-chat-view').shadowRoot.querySelector('aim-composer')`;
const MENU = `${OVERLAYS}.querySelector('.menu')`;
const rect = (e) => `(() => { const r = ${e}.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; })()`;

try {
    const server = spawn('python3', ['tools/serve.py', root, '0'], { stdio: ['ignore', 'pipe', 'ignore'] });
    children.push(server);
    const [, port] = await waitForLine(server.stdout, /serving .* at http:\/\/localhost:(\d+)\//, 10_000);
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
    ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(ev.data);
        const waiter = msg.id !== undefined && pending.get(msg.id);
        if (!waiter) return;
        pending.delete(msg.id);
        if (msg.error) waiter.reject(new Error(msg.error.message));
        else waiter.resolve(msg.result);
    });
    const send = (method, params = {}, sessionId) =>
        new Promise((resolve, reject) => {
            const id = ++nextId;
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
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

    console.log(`# ${(await send('Browser.getVersion')).product}`);
    for (const scale of [75, 100, 125, 150]) {
        for (const [layout, width] of [['wide', 1100], ['phone', 380]]) {
            const name = `scale ${scale} ${layout}`;
            const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
            const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
            const run = async (expression) => {
                const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
                if (exceptionDetails) throw new Error(`${name}: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
                return result.value;
            };
            const mouse = async (type, x, y) =>
                send('Input.dispatchMouseEvent', { type, x, y, button: 'right', buttons: type === 'mousePressed' ? 2 : 0, clickCount: 1 }, sessionId);
            await send('Page.enable', {}, sessionId);
            await send('Emulation.setDeviceMetricsOverride', { width, height: 720, deviceScaleFactor: 1, mobile: false }, sessionId);
            await send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('anotherim.scale', '${scale}') } catch (e) {}` }, sessionId);
            await send('Page.navigate', { url: `http://localhost:${port}/?backend=mock&quiet` }, sessionId);
            await run(`(async () => { for (let i = 0; i < 200 && !document.querySelector('aim-app-shell')?.shadowRoot?.querySelector('aim-chat-list'); i++) await new Promise((r) => setTimeout(r, 100)); })()`);
            await sleep(1500);

            const zoom = await run(`getComputedStyle(document.documentElement).zoom`);
            check(`${name}: the scale is in force`, Math.abs(parseFloat(zoom) - scale / 100) < 0.001, zoom);
            const win = await run(`({ w: innerWidth, h: innerHeight })`);
            const shell = await run(rect("document.querySelector('aim-app-shell')"));
            check(`${name}: the shell is the window, no taller and no wider`,
                Math.abs(shell.top) < 1 && Math.abs(shell.left) < 1 && Math.abs(shell.bottom - win.h) < 1 && Math.abs(shell.right - win.w) < 1,
                `shell ${JSON.stringify(shell)}, window ${win.w}x${win.h}`);

            if (layout === 'wide') {
                // A real right-click on a row: the menu opens where the
                // pointer is, so clientX and the rects agree on their pixels.
                const row = await run(rect(`${LIST}.querySelectorAll('li button')[1]`));
                const at = { x: Math.round(row.left + 40), y: Math.round((row.top + row.bottom) / 2) };
                await mouse('mouseMoved', at.x, at.y);
                await mouse('mousePressed', at.x, at.y);
                await mouse('mouseReleased', at.x, at.y);
                await sleep(400);
                const m = await run(`${MENU} ? ${rect(MENU)} : null`);
                // At the pointer, or as far up as it must be to end 8px
                // over the bottom when it is too tall to hang from it.
                check(`${name}: a right-click opens the menu at the pointer`,
                    !!m && Math.abs(m.left - at.x) < 2 && (Math.abs(m.top - at.y) < 2 || (m.top < at.y && Math.abs(m.bottom - (win.h - 8)) < 2)),
                    `pointer ${at.x},${at.y}, menu ${JSON.stringify(m)}`);
                await run(`anotherim.store.ui.closeMenu()`);
                await sleep(200);
                await run(`${LIST}.querySelectorAll('li button')[0].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, composed: true, clientX: innerWidth - 20, clientY: innerHeight - 10 }))`);
                await sleep(400);
                const c = await run(`${MENU} ? ${rect(MENU)} : null`);
                check(`${name}: a menu opened in the corner stays inside the window`,
                    !!c && c.left >= 0 && c.top >= 0 && c.right <= win.w && c.bottom <= win.h,
                    `menu ${JSON.stringify(c)}, window ${win.w}x${win.h}`);
                await run(`anotherim.store.ui.closeMenu()`);
            }

            await run(`anotherim.store.openChat('pavel@another.im')`);
            await sleep(800);
            const comp = await run(rect(COMPOSER));
            check(`${name}: the composer is in the window, along its bottom`,
                comp.top >= 0 && comp.bottom <= win.h + 0.5 && comp.bottom > win.h - 4 && comp.bottom > comp.top,
                `composer ${Math.round(comp.top)}..${Math.round(comp.bottom)}, window height ${win.h}`);
            const field = await run(rect(`${COMPOSER}.shadowRoot.querySelector('textarea')`));
            check(`${name}: and its field is drawn inside it`, field.bottom > field.top && field.bottom <= win.h && field.right <= win.w,
                JSON.stringify(field));
            const scroll = await run(`({ top: document.scrollingElement.scrollTop, height: document.scrollingElement.scrollHeight })`);
            check(`${name}: the page itself does not scroll`, scroll.top === 0 && scroll.height <= win.h + 1, JSON.stringify(scroll));
            await send('Target.closeTarget', { targetId });
        }
    }
} catch (err) {
    check('the scale run completed', false, err instanceof Error ? err.message : String(err));
} finally {
    for (const c of children) c.kill('SIGKILL');
    await new Promise((r) => setTimeout(r, 300));
    await rm(profile, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
}

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
