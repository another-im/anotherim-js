#!/usr/bin/env node
// page.mjs WHO COMMAND...: a Chromium that keeps running between commands. WHO: vera (our web client) or mona (Element Web).
// Its microphone and camera are media.py's files; what it plays goes to the container's sound sink, what it shows to the container's screen.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
const { chromium } = createRequire('/opt/pw/')('playwright');
const [who, ...cmds] = process.argv.slice(2);
const P = 28443, dbg = 9333, dir = `/scratch/${who}`, matrix = who === 'mona' || who === 'nils';
const URL0 = matrix ? `https://element.rtc4.test:${P}` : (process.env.WEB || `https://app.rtc4.test:${P}`);
const pw = (k) => fs.readFileSync('/accounts.env', 'utf8').match(new RegExp(`^${k}=(.+)$`, 'm'))[1];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), out = (s) => console.log(`${new Date().toISOString().slice(11, 19)} ${who}: ${s}`);
const alive = async () => { try { return (await fetch(`http://127.0.0.1:${dbg}/json/version`)).ok; } catch { return false; } };
let b, ctx, page;
const HELP = () => {
    if (window.__deep) return;
    window.__deepAll = (sel, root = document, o = []) => { o.push(...root.querySelectorAll(sel)); for (const el of root.querySelectorAll('*')) if (el.shadowRoot) window.__deepAll(sel, el.shadowRoot, o); return o; };
    window.__deep = (sel) => window.__deepAll(sel)[0] || null;
    window.__store = () => document.querySelector('aim-app-shell').store;
    const O = window.RTCPeerConnection; if (O && !window.__pcs) { window.__pcs = []; window.RTCPeerConnection = new Proxy(O, { construct(t, a) { const p = new t(...a); window.__pcs.push(p); return p; } }); }
    // The control "a wrong key": the key Element Call hands out through its widget is changed on its way, its own cryptor keeps the right one.
    window.addEventListener('message', (e) => { if (!localStorage.getItem('b3g_badkey')) return; const d = e.data;
        if (d?.api !== 'fromWidget' || d.action !== 'send_to_device' || !/encryption_keys/.test(d.data?.type || '')) return;
        const turn = (o) => { for (const k of Object.keys(o || {})) if (k === 'key' && typeof o[k] === 'string') { o[k] = (o[k][0] === 'A' ? 'B' : 'A') + o[k].slice(1); window.__turned = (window.__turned || 0) + 1; } else if (typeof o[k] === 'object') turn(o[k]); };
        turn(d.data.messages); }, true);
};
async function attach() {
    b = await chromium.connectOverCDP(`http://127.0.0.1:${dbg}`); ctx = b.contexts()[0]; page = ctx.pages()[0] || await ctx.newPage();
    await ctx.addInitScript(HELP);
}
const call = () => page.frames().find((f) => /element-call/.test(f.url()));
const C = {
    async start() {
        if (await alive()) { await attach(); return; }
        fs.mkdirSync(`${dir}/profile`, { recursive: true });
        const nss = `${process.env.HOME}/.local/share/pki/nssdb`; for (const n of [nss, `${process.env.HOME}/.pki/nssdb`]) { fs.mkdirSync(n, { recursive: true });
            try { execFileSync('certutil', ['-d', `sql:${n}`, '-N', '--empty-password'], { stdio: 'ignore' }); } catch { /* there */ }
            execFileSync('certutil', ['-d', `sql:${n}`, '-A', '-t', 'C,,', '-n', 'rtc4', '-i', '/ca.crt']); execFileSync('certutil', ['-d', `sql:${n}`, '-A', '-t', 'P,,', '-n', 'web3', '-i', '/web3.crt']); }
        for (const f of ['Lock', 'Cookie', 'Socket']) fs.rmSync(`${dir}/profile/Singleton${f}`, { force: true });
        const log = fs.openSync(`/run3/${who}-chromium.log`, 'a');
        spawn(chromium.executablePath(), ['--no-sandbox', `--user-data-dir=${dir}/profile`, `--remote-debugging-port=${dbg}`, '--window-size=1280,900', '--window-position=0,0',
            '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=/media3/${who}.wav`, `--use-file-for-fake-video-capture=/media3/${who}.mjpeg`,
            '--autoplay-policy=no-user-gesture-required', '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--enable-logging=stderr',
            '--disable-features=WebRtcHideLocalIpsWithMdns,LocalNetworkAccessChecks,CalculateNativeWinOcclusion', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
            'about:blank'], { detached: true, stdio: ['ignore', log, log], env: { ...process.env, DISPLAY: ':7' } }).unref();
        for (let i = 0; i < 80 && !await alive(); i++) await sleep(250);
        await attach(); out(`Chromium ${b.version()}`);
    },
    async up() {
        await C.start(); await page.goto('about:blank');
        if (matrix) { await page.goto(`${URL0}/#/home`);
            for (let i = 0; i < 90; i++) {
                if (await page.evaluate(() => !!window.mxMatrixClientPeg?.get()?.isInitialSyncComplete?.()).catch(() => false)) return out('signed in');
                // Its lock of a page killed less than half a minute ago.
                await page.evaluate(() => { const b = document.querySelectorAll('button'); if (/open in another window/.test(document.body.innerText)) [...b].find((x) => /^Continue$/.test(x.innerText.trim()))?.click(); }).catch(() => 0);
                if (/welcome|login/.test(page.url())) { if (!/login/.test(page.url())) await page.goto(`${URL0}/#/login`);
                    const f = page.locator('input[name=username]');
                    if (await f.count()) { await f.fill(who); await page.locator('input[name=password]').fill(pw(`matrix_${who}`)); await page.locator('input[type=submit], button[type=submit]').first().click(); await sleep(4000); } }
                await sleep(1000); }
        } else { await page.goto(`${URL0}/`); await page.waitForFunction(() => { const r = document.querySelector('aim-app-shell'); return r?.store && r.shadowRoot && !r.shadowRoot.querySelector('.gate'); }, null, { timeout: 90000 });
            await sleep(1500); const acc = `${who}@rtc4.test`;
            const known = await page.evaluate((a) => a in (__store().state.connState || {}), acc);
            if (!known) { for (const [key, value] of [['olm_enabled', '1'], ['matrix_rtc_private_focus', '1']]) out(`setting ${key}: ` + await page.evaluate(async (a) => { try { await __store().api.wire.setting.set(a); return 'set'; } catch (e) { return String(e.message || e); } }, { key, value }));
                await page.evaluate(([a, p]) => __store().signIn(a, p, ''), [acc, pw(`xmpp_${who}`)]); }
            for (let i = 0; i < 90; i++) { if (await page.evaluate((a) => __store().state.connState[a] === 'connected', acc)) return out('signed in'); await sleep(1000); } }
        await C.shot(`${who}-signin`); throw new Error('not signed in');
    },
    async ejoin(room) { // Element: start or join the room's call, past the lobby
        await page.evaluate((r) => window.mxDispatcher.dispatch({ action: 'view_room', room_id: r, view_call: true, skipLobby: true }), room);
        for (let i = 0; i < 60; i++) { await sleep(1000); const n = await call()?.evaluate(() => (window.__pcs || []).filter((p) => p.connectionState === 'connected').length).catch(() => 0); if (n) return out(`in the call (${i + 1} s)`); }
        await C.shot(`${who}-join`); throw new Error('no connection to the media server in 60 s');
    },
    async eleave() { const b = await call()?.$('[data-testid=incall_leave]').catch(() => null); if (!b) return out('in no call'); await b.click({ timeout: 4000 }).catch(() => b.evaluate((e) => e.click())); await sleep(2000); out('left'); },
    async emic() { await call().getByTestId('incall_mute').click(); await sleep(500); out('microphone button pressed'); },
    async ecam() { await call().getByTestId('incall_videomute').click(); await sleep(500); out('camera button pressed'); },
    async shot(n) { await page.screenshot({ path: `/run3/${n}.png` }); out(`${n}.png`); },
    async js(code) { out(JSON.stringify(await page.evaluate(code))); },
    async fjs(code) { out(JSON.stringify(await call().evaluate(code))); },
    async click(sel) { await page.evaluate((s) => __deep(s).click(), sel); },
    async sleep(s) { await sleep(s * 1000); },
};
try { if (!['start', 'up'].includes(cmds[0])) await attach();
    for (const c of cmds) { const i = c.search(/[:]/), n = i < 0 ? c : c.slice(0, i); await C[n](i < 0 ? undefined : c.slice(i + 1)); }
    process.exit(0);
} catch (e) { out('ERROR ' + String(e.message).split('\n').slice(0, 3).join(' ')); process.exit(1); }
