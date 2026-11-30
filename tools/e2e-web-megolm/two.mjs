/*
 * two.mjs -- the browser half of tools/e2e-web-megolm: juliet and romeo,
 * each the web build (the UI and the wasm libtacky with its own Megolm
 * device) in a browser context of its own in one headless Chromium, against
 * the rig run.sh started. Each step prints one line: PASS, FAIL (with what
 * it saw) or SKIP (not exercised, and why); the run fails on any FAIL.
 *
 *   node --experimental-websocket two.mjs DIST STATE WSS_URL
 *
 * Chromium over the DevTools protocol with no automation library, as
 * tools/e2e-web-voice/browser.mjs. CHROME names the browser (chromium).
 *
 * What goes through the app's views: the padlock's selector (a right click
 * on the chat header's lock: its Megolm item, "Turning on…", the confirm),
 * the lock's Megolm shield, the Encryption window's device rows and trust
 * words, its verify menu ("Verify with emoji") and the emoji verification
 * sheet's Accept / They match / Done on both sides. What goes through the
 * page's store and backend (no view needed for it): signing in, the roster,
 * making the rooms (the New group sheet's own steps: join, configure,
 * invite), sending (store.send, store.sendFile), the edit and the reaction
 * (the API the message menu calls), and the `matrix state` reads that say
 * can_encrypt and reason.
 */
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile, appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [dist = 'dist/web', state = 'build/me-e2e', wss = 'wss://127.0.0.1:56443/ws'] = process.argv.slice(2);
const chrome = process.env.CHROME ?? 'chromium';
const DOMAIN = 'example.local';
const J = `juliet@${DOMAIN}`;
const R = `romeo@${DOMAIN}`;
const T = `test@${DOMAIN}`;
const MUC = `conference.${DOMAIN}`;
const log = join(state, 'browser.log');
const results = [];
const children = [];
const profile = await mkdtemp(join(tmpdir(), 'anotherim-me-e2e-'));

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

/* Helpers every evaluation has. The menu, confirm and toast of the page's
 * UI are wrapped once (__hook): a menu a view opens is kept in __menus (its
 * items, to read and run), a confirm says yes unless __no is set and keeps
 * its title, a toast is kept. */
const HELPERS = `
window.__deep = (sel, root = document) => {
    const hit = root.querySelector(sel);
    if (hit) return hit;
    for (const el of root.querySelectorAll('*')) {
        if (el.shadowRoot) { const h = window.__deep(sel, el.shadowRoot); if (h) return h; }
    }
    return null;
};
window.__deepAll = (sel, root = document, out = []) => {
    out.push(...root.querySelectorAll(sel));
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot) window.__deepAll(sel, el.shadowRoot, out);
    return out;
};
window.__store = () => document.querySelector('aim-app-shell').store;
window.__mx = () => __store().feature('matrix', () => { throw new Error('no matrix feature'); });
window.__until = async (fn, ms, what) => {
    const end = Date.now() + ms;
    for (;;) {
        const v = await fn();
        if (v) return v;
        if (Date.now() > end) throw new Error('timed out: ' + (typeof what === 'function' ? what() : what));
        await new Promise((r) => setTimeout(r, 200));
    }
};
window.__hook = () => {
    if (window.__hooked) return;
    window.__hooked = true;
    window.__menus = []; window.__confirms = []; window.__toasts = []; window.__no = false;
    const ui = __store().ui;
    const menu = ui.menu.bind(ui);
    ui.menu = (spec) => { window.__menus.push(spec); return menu(spec); };
    ui.confirm = async (o) => { window.__confirms.push(o.title); return !window.__no; };
    const toast = ui.toast.bind(ui);
    ui.toast = (text, ms) => { window.__toasts.push(text); return toast(text, ms); };
    window.__mev = [];
    __store().backend.on('matrix', null, (args, _m, name) => window.__mev.push(name + ' ' + JSON.stringify(args).slice(0, 300)));
    for (const m of ['message', 'file']) __store().backend.on(m, null, (args, _m, name) => { if (!/^(Typing|Chatstate|Displayed|Received|Read)$/.test(name)) window.__mev.push(m + ' ' + name + ' ' + JSON.stringify(args).slice(0, 300)); });
};
window.__items = (spec) => (spec?.items || []).filter(Boolean).map((i) => ({ label: i.label, subtitle: i.subtitle || '', disabled: !!i.disabled, checked: i.checked }));
window.__lock = () => __deep('aim-chat-view')?.shadowRoot?.querySelector('.tool.lock');
/* Why there is no lock yet: the chat open, the view, its header's tools, OMEMO's chat state. */
window.__why = async () => {
    const s = __store(), v = __deep('aim-chat-view');
    const st = await s.backend.request('omemo', 'chat_state', { acc: s.state.activeAccount, jid: s.state.openChat }).catch((e) => String(e));
    return JSON.stringify({ open: s.state.openChat, active: s.state.activeAccount, view: !!v, chat: v?.chat?.jid ?? null,
        tools: [...(v?.shadowRoot?.querySelectorAll('.tool') ?? [])].map((b) => b.className), omemo: st });
};
/* The padlock's selector, as a right click opens it: the menu it opened. */
window.__selector = async () => {
    const lock = await __until(async () => { const l = __lock(); if (!l) window.__lastWhy = await __why(); return l; }, 30000, () => 'the chat header lock ' + window.__lastWhy);
    
    const n = window.__menus.length;
    lock.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true, clientX: 10, clientY: 10 }));
    await __until(() => window.__menus.length > n, 5000, 'a menu from the padlock');
    const spec = window.__menus[window.__menus.length - 1];
    __store().ui.closeMenu();
    return spec;
};
/* Whatever menu the padlock opens, by a right click or else a tap (a chat that cannot be encrypted has its menu on the tap); null when neither opens one. */
window.__padMenu = async () => {
    const lock = await __until(async () => { const l = __lock(); if (!l) window.__lastWhy = await __why(); return l; }, 30000, () => 'the chat header lock ' + window.__lastWhy);
    
    for (const ev of ['contextmenu', 'click']) {
        const n = window.__menus.length;
        lock.dispatchEvent(new MouseEvent(ev, { bubbles: true, composed: true, cancelable: true, clientX: 10, clientY: 10 }));
        await new Promise((r) => setTimeout(r, 600));
        if (window.__menus.length > n) {
            __store().ui.closeMenu();
            return { how: ev, items: __items(window.__menus[window.__menus.length - 1]) };
        }
        __store().ui.close?.();
    }
    return { how: 'none', items: [] };
};
window.__msgs = () => (__store().state.messages || []).map((m) => ({
    id: m.id || '', ts: m.timestamp, out: !!m.is_outgoing, enc: m.encryption || '',
    body: m.content?.body ?? m.content?.caption ?? m.body ?? '', edited: !!m.edited,
    reactions: Object.keys(m.reactions || {}), urls: (m.content?.attachments || []).map((a) => a.url || ''),
    names: (m.content?.attachments || []).map((a) => a.name || ''), error: m.error || m.fail_reason || '',
}));
`;

function result(step, status, detail = '') {
    results.push({ step, status, detail });
    console.log(`${status.padEnd(4)} ${step}${detail ? ` -- ${detail}` : ''}`);
}

/** Run FN as a step: PASS when it returns, FAIL with the error when it throws; a later step needing it is SKIP. */
const done = new Set();
let diag = async () => '';
async function step(name, needs, fn) {
    const missing = needs.filter((n) => !done.has(n));
    if (missing.length) return result(name, 'SKIP', `needs ${missing.join(', ')}`);
    try {
        const detail = await fn();
        done.add(name);
        result(name, 'PASS', typeof detail === 'string' ? detail : detail === undefined ? '' : JSON.stringify(detail));
    } catch (err) {
        let more = '';
        try {
            more = await diag();
        } catch (e) {
            more = 'diag failed: ' + e;
        }
        result(name, 'FAIL', String(err?.message ?? err).slice(0, 1500) + (more ? `\n      ${more.slice(0, 6000)}` : ''));
    }
}

let exitCode = 0;
try {
    const server = spawn('python3', ['tools/serve.py', dist, '0'], { stdio: ['ignore', 'pipe', 'inherit'] });
    children.push(server);
    const [, port] = await waitForLine(server.stdout, /serving .* at http:\/\/[^:]+:(\d+)\//, 10_000);
    const pageUrl = `http://localhost:${port}/`;
    const browser = spawn(chrome, [
        '--headless=new', '--disable-gpu', '--no-sandbox', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
        // The rig's certificate is its own, and its XEP-0363 service sends no CORS headers (a deployment's
        // upload host does): the page's PUT and GET of a file would be refused cross-origin otherwise.
        // ME_CORS=1 keeps web security on, to see what the rig's upload service answers a page.
        // Upload slots on the domain's name (ME_UPLOAD_HOST, run.sh), the account's own server: that name is the loopback.
        ...(/^[0-9.]*$/.test(process.env.ME_UPLOAD_HOST || '') ? [] : [`--host-resolver-rules=MAP ${process.env.ME_UPLOAD_HOST} 127.0.0.1`]),
        '--ignore-certificate-errors', ...(process.env.ME_CORS === '1' ? [] : ['--disable-web-security']), '--window-size=1280,800', 'about:blank',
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
    const listeners = [];
    ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(ev.data);
        if (msg.id === undefined) {
            for (const l of listeners) l(msg);
            return;
        }
        const w = pending.get(msg.id);
        if (!w) return;
        pending.delete(msg.id);
        if (msg.error) w.reject(new Error(msg.error.message));
        else w.resolve(msg.result);
    });
    const send = (method, params = {}, sessionId, ms = 60_000) =>
        new Promise((resolve, reject) => {
            const id = ++nextId;
            const timer = setTimeout(() => {
                pending.delete(id);
                reject(new Error(`${method} did not answer`));
            }, ms);
            pending.set(id, {
                resolve: (v) => (clearTimeout(timer), resolve(v)),
                reject: (e) => (clearTimeout(timer), reject(e)),
            });
            ws.send(JSON.stringify({ id, method, params, sessionId }));
        });

    /** One account's page in a browser context of its own (its own storage, worker and Megolm device). */
    async function open(who) {
        const { browserContextId } = await send('Target.createBrowserContext', { disposeOnDetach: true });
        const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId });
        const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
        await send('Page.enable', {}, sessionId);
        await send('Runtime.enable', {}, sessionId);
        listeners.push((msg) => {
            if (msg.sessionId !== sessionId) return;
            if (msg.method === 'Runtime.consoleAPICalled') {
                const text = msg.params.args.map((a) => a.value ?? a.description ?? '').join(' ');
                void appendFile(log, `[${who} ${msg.params.type}] ${text}\n`);
            } else if (msg.method === 'Runtime.exceptionThrown') {
                void appendFile(log, `[${who} exception] ${JSON.stringify(msg.params.exceptionDetails).slice(0, 2000)}\n`);
            }
        });
        const loaded = new Promise((resolve) => listeners.push((m) => m.sessionId === sessionId && m.method === 'Page.loadEventFired' && resolve()));
        await send('Page.navigate', { url: pageUrl }, sessionId);
        await loaded;
        const page = async (body, ms = 120_000) => {
            const r = await send(
                'Runtime.evaluate',
                { awaitPromise: true, returnByValue: true, userGesture: true, expression: `(async () => { ${HELPERS}\n${body} })()` },
                sessionId,
                ms + 5000,
            );
            if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
            return r.result.value;
        };
        const shot = async (name) => {
            const { data } = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
            await writeFile(join(state, `${who}-${name}.png`), Buffer.from(data, 'base64'));
        };
        const dumpLog = async () => {
            const tail = await page(`const t = await __store().backend.request('log', 'read', { lines: 4000 }); return typeof t === 'string' ? t : JSON.stringify(t);`, 30_000);
            await writeFile(join(state, `libtacky-${who}.log`), tail);
        };
        return { who, page, shot, dumpLog };
    }

    const jul = await open('juliet');
    const rom = await open('romeo');
    const both = [jul, rom];
    let mevAt = [0, 0];
    diag = async () => {
        const out = [];
        for (const [i, p] of both.entries()) {
            out.push(p.who + ': ' + (await p.page(`const s = __store();
                return JSON.stringify({ events: (window.__mev || []).slice(${mevAt[i]}).filter((e) => !/^(Members|State|DeviceTrust|OwnKeysReady|CrossSigning) |^message (New|Tail|OwnRead|Confirmed|Edited|CatchupDone|Reactions?) /.test(e)).slice(-30), toasts: (window.__toasts || []).slice(-5),
                    transfers: Object.entries(s.state.transfers || {}).slice(-3), uploadedUrls: window.__upUrls || [], uploads: (s.state.uploads || []).slice(-3).map((u) => ({ name: u.name, error: u.error, progress: u.progress, done: u.done, chat: u.chat })), sas: s.feature('matrix', () => null)?.verifications ?? [] });`, 20_000)));
            mevAt[i] = await p.page(`return (window.__mev || []).length;`, 10_000);
        }
        return out.join('\n      ');
    };
    const s = JSON.stringify;

    await step('app up, signed in (both)', [], async () => {
        for (const [p, acc, pass] of [[jul, J, 'julietpass'], [rom, R, 'romeopass']]) {
            await p.page(`await __until(() => { const r = document.querySelector('aim-app-shell')?.shadowRoot; return r && !r.querySelector('.gate'); }, 180000, 'the app'); return 1;`, 180_000);
            await p.page(`const b = __store().backend;
                await b.request('log', 'set_enabled', { enabled: true }).catch(() => undefined);
                await b.request('log', 'set_level', { level: 'debug' }).catch(() => undefined);
                return 1;`);
            await p.page(`__store().signIn(${s(acc)}, ${s(pass)}, ${s(wss)});
                await __until(() => __store().state.connState[${s(acc)}] === 'connected', 90000, () => 'connected: ' + JSON.stringify(__store().state.connState));
                __hook(); return 1;`, 100_000);
        }
    });

    await step('roster: juliet and romeo subscribed both ways', ['app up, signed in (both)'], async () => {
        await jul.page(`__store().backend.notify('roster', 'add', { acc: ${s(J)}, jid: ${s(R)}, name: 'Romeo' }); return 1;`);
        await rom.page(`__store().backend.notify('roster', 'add', { acc: ${s(R)}, jid: ${s(J)}, name: 'Juliet' }); return 1;`);
        const subs = [];
        for (const [p, peer] of [[jul, R], [rom, J]]) {
            subs.push(await p.page(`return await __until(async () => { const all = await __store().backend.request('roster', 'get', { acc: __store().state.activeAccount });
                const it = (all || []).find((r) => r.jid === ${s(peer)}); return it?.subscription === 'both' ? 'both' : null; }, 60000, 'subscription both');`, 70_000));
        }
        return subs.join(', ');
    });

    await step('own Megolm device (own_keys) on both', ['app up, signed in (both)'], async () => {
        const out = [];
        for (const [p, acc] of [[jul, J], [rom, R]]) {
            out.push(await p.page(`const k = await __until(async () => { const k = await __store().backend.request('matrix', 'own_keys', { acc: ${s(acc)} }).catch((e) => ({ err: String(e) })); return k?.device_id ? k : null; }, 90000, 'own_keys device_id');
                return ${s(acc)} + ' ' + k.mxid + ' ' + k.device_id + ' cross_signing=' + k.cross_signing + ' ready=' + k.cross_signing_ready;`, 100_000));
        }
        return out.join('; ');
    });

    const DM = ['roster: juliet and romeo subscribed both ways', 'own Megolm device (own_keys) on both'];
    await step('1:1 matrix state before: can_encrypt, reason', DM, async () => {
        return await jul.page(`await __store().openChat(${s(R)}, ${s(J)});
            const st = await __until(async () => { const st = await __store().backend.request('matrix', 'state', { acc: ${s(J)}, jid: ${s(R)} }).catch((e) => ({ err: String(e) }));
                return st && !st.err && st.can_encrypt ? st : null; }, 60000, 'can_encrypt in matrix state');
            return JSON.stringify({ encrypted: st.encrypted, can_encrypt: st.can_encrypt, reason: st.reason, members: (st.members || []).map((m) => m.mxid + ':' + (m.devices || []).length) });`, 70_000);
    });

    await step('padlock offers Megolm (selector), then "Turning on…" until <State>', ['1:1 matrix state before: can_encrypt, reason'], async () => {
        const r = await jul.page(`await __until(() => __mx().peek(${s(J)}, ${s(R)}).known && __mx().peek(${s(J)}, ${s(R)}).canEncrypt, 30000, 'the view knows can_encrypt');
            const first = __items(await __selector());
            const spec = window.__menus[window.__menus.length - 1];
            const item = spec.items.filter(Boolean).find((i) => i.label === 'Megolm');
            if (!item || item.disabled) throw new Error('no Megolm item: ' + JSON.stringify(first));
            item.run();
            await __until(() => window.__confirms.includes('Switch to Megolm?'), 5000, 'the confirm');
            // Right after the press: the selector says Turning on… (unless <State> was faster).
            const during = __mx().switching(${s(J)}, ${s(R)}) ? __items(await __selector()) : 'already on';
            await __until(() => __mx().isMatrix(${s(J)}, ${s(R)}), 60000, 'matrix <State> encrypted');
            await __until(() => __lock()?.querySelector('.matrix-shield'), 20000, 'the lock shows the Megolm shield');
            return JSON.stringify({ first, during, lockTitle: __lock().title, toasts: window.__toasts });`, 90_000);
        const v = JSON.parse(r);
        if (v.during !== 'already on' && !v.during.some((i) => i.label === 'Megolm' && i.subtitle === 'Turning on…' && i.disabled))
            throw new Error('no "Turning on…" while switching: ' + r);
        return r;
    });

    const ON = ['padlock offers Megolm (selector), then "Turning on…" until <State>'];
    let jKey = '';
    await step('juliet sends, romeo reads (Megolm)', ON, async () => {
        await jul.page(`__store().send('hello from juliet over megolm'); return 1;`);
        const r = await rom.page(`await __store().openChat(${s(J)}, ${s(R)});
            const m = await __until(() => __msgs().find((m) => !m.out && m.body === 'hello from juliet over megolm'), 60000, () => 'messages: ' + JSON.stringify(__msgs().slice(-5)));
            return JSON.stringify(m);`, 70_000);
        const m = JSON.parse(r);
        if (m.enc !== 'matrix') throw new Error('read, but encryption is ' + s(m.enc) + ': ' + r);
        jKey = await jul.page(`return (__msgs().find((m) => m.out && m.body === 'hello from juliet over megolm') || {}).id || '';`);
        return r;
    });

    await step("romeo's chat turns Megolm by the received event (<State>)", ['juliet sends, romeo reads (Megolm)'], async () => {
        return await rom.page(`await __until(() => __mx().isMatrix(${s(R)}, ${s(J)}), 30000, 'romeo isMatrix');
            await __until(() => __lock()?.querySelector('.matrix-shield'), 20000, "romeo's lock shows the shield"); return __lock().title;`, 60_000);
    });

    await step('romeo sends, juliet reads (Megolm)', ['juliet sends, romeo reads (Megolm)'], async () => {
        await rom.page(`__store().send('hello back from romeo'); return 1;`);
        return await jul.page(`const m = await __until(() => __msgs().find((m) => !m.out && m.body === 'hello back from romeo'), 60000, () => 'messages: ' + JSON.stringify(__msgs().slice(-5)));
            if (m.enc !== 'matrix') throw new Error('encryption ' + m.enc); return JSON.stringify(m);`, 70_000);
    });

    await step('edit (juliet edits, romeo sees it)', ['juliet sends, romeo reads (Megolm)'], async () => {
        if (!jKey) throw new Error('no id for juliet\'s message');
        await jul.page(`await __store().api.messageEdit(${s(J)}, ${s(R)}, ${s(jKey)}, 'hello from juliet, edited'); return 1;`);
        return await rom.page(`const m = await __until(() => __msgs().find((m) => !m.out && m.body === 'hello from juliet, edited'), 60000, () => 'messages: ' + JSON.stringify(__msgs().slice(-5)));
            return JSON.stringify(m);`, 70_000);
    });

    await step('reaction (romeo reacts, juliet sees it)', ['juliet sends, romeo reads (Megolm)'], async () => {
        const rKey = await rom.page(`return (__msgs().find((m) => !m.out && m.body.startsWith('hello from juliet')) || {}).id || '';`);
        if (!rKey) throw new Error("romeo has no id for juliet's message");
        await rom.page(`await __store().api.messageReact(${s(R)}, ${s(J)}, ${s(rKey)}, '👍'); return 1;`);
        return await jul.page(`const m = await __until(() => __msgs().find((m) => m.id === ${s(jKey)} && m.reactions.includes('👍')), 60000, () => 'messages: ' + JSON.stringify(__msgs().slice(-5)));
            return JSON.stringify(m);`, 70_000);
    });

    /*
     * A file in a Megolm chat (lane W: the wasm libtacky's sealed transfers,
     * the page PUTting and GETting the ciphertext for the worker): FROM sends
     * a file made by MAKE (page code giving a File) in the open chat; TO waits
     * for the row and opens it the app's way (Store.attachmentBytes: `file
     * download` then `file read`), and the bytes must be the sender's.
     */
    const fileOver = async (from, to, make, name, extra = '') => {
        // A picture with its preview: the receiver's auto-download cap below the picture and above its preview,
        // so the row draws the preview the library fetched (the picture itself stays where it is).
        if (extra === 'thumb') await to.page(`__store().settings.set('attachment_autofetch_max', '100000'); return 1;`);
        const sentBytes = await from.page(`const f = await (async () => { ${make} })();
            window.__sentBytes = Array.from(new Uint8Array(await f.arrayBuffer()));
            __store().sendFile([f]); return window.__sentBytes.length;`);
        const sent = JSON.parse(await from.page(`const m = await __until(() => __msgs().find((m) => m.out && m.names.includes(${s(name)}) && (m.urls.some((u) => u) || m.error)), 90000, () => 'messages: ' + JSON.stringify(__msgs().slice(-3)) + ' uploads: ' + JSON.stringify((__store().state.uploads || []).slice(-2)));
            if (m.error) throw new Error('the send failed: ' + m.error);
            return JSON.stringify(m);`, 100_000));
        let drawn = '';
        if (extra === 'thumb') {
            // The receiver's row gets the preview (Attachment.thumb, a data: URI the library fetched and checked), and
            // the chat draws it: the row's veiled picture is an <img> with that data: src, the picture not fetched.
            drawn = await to.page(`const att = await __until(() => {
                    const m = (__store().state.messages || []).find((x) => !x.is_outgoing && (x.content?.attachments || []).some((a) => a.name === ${s(name)}));
                    const a = (m?.content?.attachments || []).find((a) => a.name === ${s(name)});
                    return a && /^data:image\\//.test(a.thumb || '') ? a : null;
                }, 90000, () => 'rows: ' + JSON.stringify((__store().state.messages || []).slice(-2).map((x) => (x.content?.attachments || []).map((a) => ({ name: a.name, thumb: String(a.thumb || '').slice(0, 40) })))));
                const imgs = (root) => [...root.querySelectorAll('*')].flatMap((e) => [...(e.tagName === 'IMG' ? [e] : []), ...(e.shadowRoot ? imgs(e.shadowRoot) : [])]);
                const img = await __until(() => imgs(document).find((i) => i.alt === ${s(name)} && i.classList.contains('shot') && i.getAttribute('src') === att.thumb), 30000,
                    () => 'pictures drawn: ' + JSON.stringify(imgs(document).filter((i) => i.classList.contains('shot')).map((i) => ({ alt: i.alt, cls: i.className, src: (i.getAttribute('src') || '').slice(0, 30) }))));
                const big = await __store().backend.request('file', 'describe', { acc: __store().state.activeAccount, url: (__msgs().find((m) => !m.out && m.names.includes(${s(name)})) || {}).urls?.find((u) => u) || '' }).catch(() => ({}));
                return 'receiver row thumb ' + att.thumb.length + ' chars ' + att.thumb.slice(0, 22) + '…, ' + (att.thumb_width || '?') + 'x' + (att.thumb_height || '?')
                    + '; drawn <img class="' + img.className + '" src=data:…>; picture fetched before the tap: ' + (big?.downloaded ? 'yes' : 'no');`, 120_000);
            await to.page(`__store().settings.set('attachment_autofetch_max', '5242880'); return 1;`);
        }
        const got = JSON.parse(await to.page(`const m = await __until(() => __msgs().find((m) => !m.out && m.names.includes(${s(name)}) && m.urls.some((u) => u)), 90000, () => 'messages: ' + JSON.stringify(__msgs().slice(-3)));
            const url = m.urls.find((u) => u);
            const t0 = Date.now();
            const bytes = await __store().attachmentBytes(url);
            const att = (__store().state.messages.find((x) => (x.content?.attachments || []).some((a) => a.url === url))?.content?.attachments || []).find((a) => a.url === url) || {};
            let thumb = '';
            if (att.thumb_url) { const tb = await __store().attachmentBytes(att.thumb_url).catch((e) => ({ err: String(e) })); thumb = tb.err ? 'thumb fetch failed: ' + tb.err : 'thumb ' + tb.byteLength + ' B via ' + att.thumb_url.split('#')[0]; }
            else if (att.thumb) thumb = 'thumb inline ' + String(att.thumb).length + ' chars';
            return JSON.stringify({ m, url, bytes: Array.from(bytes), ms: Date.now() - t0, thumb, enc: m.enc });`, 120_000));
        const want = sentBytes;
        if (!sent.urls.some((u) => u.startsWith('megolm+https://'))) throw new Error('sender url not megolm+https: ' + s(sent.urls));
        if (!got.url.startsWith('megolm+https://')) throw new Error('receiver url not megolm+https: ' + got.url);
        if (got.enc !== 'matrix') throw new Error('received row encryption ' + got.enc);
        const sentArr = await from.page(`return window.__sentBytes;`);
        const same = got.bytes.length === want && got.bytes.every((b, i) => b === sentArr[i]);
        if (!same) throw new Error(`bytes differ: sent ${want} B, opened ${got.bytes.length} B`);
        let preview = '';
        if (extra === 'thumb') {
            // The sender's preview went up as its own sealed PUT (an EncryptedFile of its own in the event):
            // its row names it, and it opens.
            preview = await from.page(`const url = ${s(sent.urls.find((u) => u))};
                const att = (__store().state.messages.find((x) => (x.content?.attachments || []).some((a) => a.url === url))?.content?.attachments || []).find((a) => a.url === url) || {};
                if (!att.thumb_url) throw new Error('the sender row names no preview: ' + JSON.stringify(Object.keys(att)));
                if (!att.thumb_url.startsWith('megolm+https://')) throw new Error('preview url ' + att.thumb_url.split('#')[0]);
                const tb = await __store().attachmentBytes(att.thumb_url);
                return 'sender preview ' + tb.byteLength + ' B via ' + att.thumb_url.split('#')[0] + ' (sealed PUT), opens';`, 60_000);
        }
        return `${name}: ${want} B sent, opened ${got.bytes.length} B equal in ${got.ms} ms; url ${got.url.replace(/#.*/, '#…')}${preview ? '; ' + preview : ''}; receiver preview: ${drawn || got.thumb || 'none'}`;
    };
    const textFile = (name, text) => `return new File([new TextEncoder().encode(${s(text)})], ${s(name)}, { type: 'text/plain' });`;
    // A picture over the receiver's 100000-byte cap of the preview steps (a 400x300 patch of noise), its preview
    // (the app's 160-pixel JPEG) far under it.
    const pngFile = (name) => `const c = new OffscreenCanvas(1200, 900); const g = c.getContext('2d');
        g.fillStyle = '#c33'; g.fillRect(0, 0, 1200, 900); g.fillStyle = '#3c3'; g.fillRect(40, 40, 480, 360);
        for (let i = 0; i < 400; i++) { g.fillStyle = 'hsl(' + (i * 7) + ',60%,50%)'; g.fillRect((i * 37) % 1200, (i * 53) % 900, 24, 24); }
        const noise = g.createImageData(400, 300);
        for (let i = 0; i < noise.data.length; i++) noise.data[i] = (i & 3) === 3 ? 255 : Math.floor(Math.random() * 256);
        g.putImageData(noise, 700, 500);
        const b = await c.convertToBlob({ type: 'image/png' });
        if (b.size <= 100000) throw new Error('the picture is only ' + b.size + ' B');
        return new File([b], ${s(name)}, { type: 'image/png' });`;

    await step('file (megolm+https) juliet -> romeo, romeo opens it', ['juliet sends, romeo reads (Megolm)'], async () =>
        fileOver(jul, rom, textFile('megolm-note.txt', 'megolm file body ' + 'x'.repeat(2000)), 'megolm-note.txt'));
    await step('file (megolm+https) romeo -> juliet, juliet opens it', ['juliet sends, romeo reads (Megolm)'], async () =>
        fileOver(rom, jul, textFile('romeo-reply.txt', 'romeo answers with a file ' + 'y'.repeat(70000)), 'romeo-reply.txt'));
    await step('image with its preview juliet -> romeo, romeo opens it', ['juliet sends, romeo reads (Megolm)'], async () =>
        fileOver(jul, rom, pngFile('balcony.png'), 'balcony.png', 'thumb'));
    await step('image with its preview romeo -> juliet, juliet opens it', ['juliet sends, romeo reads (Megolm)'], async () =>
        fileOver(rom, jul, pngFile('orchard.png'), 'orchard.png', 'thumb'));

    // The Encryption window of the chat: the device rows and their one trust word each.
    const rows = (who, peerJid) => `for (let i = 0; i < 5; i++) __store().ui.close(); await new Promise((r) => setTimeout(r, 300));
        __store().ui.open('encryption-info', { acc: ${s(who)}, jid: ${s(peerJid)} });
        const el = await __until(() => __deep('aim-encryption-info'), 15000, 'the Encryption window');
        await __until(() => el.shadowRoot?.querySelector('.matrix-member .device, .matrix-member [data-device], .matrix-members .member'), 30000, () => 'device rows: ' + (el.shadowRoot?.innerHTML || '').slice(0, 800));
        const text = (n) => (n?.textContent || '').replace(/\\s+/g, ' ').trim();
        const member = el.shadowRoot.querySelector('.matrix-member');`;
    await step('device list with one trust word (juliet sees romeo)', ON, async () => {
        return await jul.page(`${rows(J, R)}
            return text(member).slice(0, 400);`, 60_000);
    });

    await step('SAS verification juliet <-> romeo, verified on both', ON, async () => {
        // juliet: the window's verify for romeo, "Verify with emoji" where it is a menu.
        const start = await jul.page(`${rows(J, R)}
            const n = window.__menus.length;
            const btn = member.querySelector('button.verify, .verify button, button[class*="verify"]') || el.shadowRoot.querySelector('button.verify, .tool.verify');
            if (!btn) throw new Error('no verify button: ' + text(member).slice(0, 300));
            btn.click();
            await new Promise((r) => setTimeout(r, 300));
            if (window.__menus.length > n) {
                const it = window.__menus[window.__menus.length - 1].items.filter(Boolean).find((i) => i.label === 'Verify with emoji');
                if (!it) throw new Error('verify menu without emoji: ' + JSON.stringify(__items(window.__menus[window.__menus.length - 1])));
                it.run();
            }
            await __until(() => __mx().verifications.some((v) => v.ours), 20000, 'our verification');
            return btn.className;`, 60_000);
        // romeo: the sheet's Accept.
        await rom.page(`const sheet = await __until(() => __deep('aim-matrix-sas')?.shadowRoot?.querySelector('.btn.accept'), 60000, () => 'the request: ' + JSON.stringify(__mx().verifications));
            sheet.click(); return 1;`, 70_000);
        // Both: the emoji, then They match.
        const emoji = [];
        for (const p of both) {
            emoji.push(await p.page(`const b = await __until(() => __deep('aim-matrix-sas')?.shadowRoot?.querySelector('.btn.match'), 60000, () => 'emoji: ' + JSON.stringify(__mx().verifications));
                const e = (__mx().verifications.find((v) => v.emoji?.length) || {}).emoji || [];
                b.click(); return e.map((x) => x.emoji || x.symbol || x.description || '').join('');`, 70_000));
        }
        if (emoji[0] !== emoji[1]) throw new Error('the two sides show different emoji: ' + emoji.join(' / '));
        const finals = [];
        for (const p of both) {
            finals.push(await p.page(`await __until(() => __mx().verifications.some((v) => v.stage === 'done'), 60000, () => 'done: ' + JSON.stringify(__mx().verifications.map((v) => v.stage + ' ' + v.reason)));
                const fin = __deep('aim-matrix-sas')?.shadowRoot?.querySelector('.btn.finish'); if (fin) fin.click(); return 'done';`, 70_000));
        }
        return `started by ${start}; emoji ${emoji[0]}; ${finals.join(', ')}`;
    });

    await step('after SAS: <DeviceTrust> redraws rows, Verified on both', ['SAS verification juliet <-> romeo, verified on both'], async () => {
        const out = [];
        for (const [p, me, peer] of [[jul, J, R], [rom, R, J]]) {
            out.push(await p.page(`const v = await __until(() => { const v = __mx().view(${s(me)}, ${s(peer)}); const m = v.members.find((m) => m.jid === ${s(peer)});
                    return m && m.devices.some((d) => d.trust === 'verified') ? m : null; }, 60000, () => JSON.stringify(__mx().view(${s(me)}, ${s(peer)}).members.map((m) => [m.jid, m.devices.map((d) => d.device_id + ':' + d.trust)])));
                ${rows(me, peer)}
                await __until(() => /Verified/.test(text(el.shadowRoot.querySelector('.matrix-member'))), 20000, () => 'row: ' + text(el.shadowRoot.querySelector('.matrix-member')).slice(0, 300));
                return ${s(me)} + ': ' + text(el.shadowRoot.querySelector('.matrix-member')).slice(0, 200);`, 90_000));
        }
        return out.join(' | ');
    });

    // Rooms: as the New group sheet makes them (state/create-room.ts): join (create), the owner form, members.
    const makeRoom = (local, { membersOnly, whois }) => `const b = __store().backend, acc = ${s(J)}, room = ${s(local + '@' + MUC)};
        await b.request('muc', 'join', { acc, jid: room, nick: 'juliet' });
        const form = await b.request('muc', 'get_config', { acc, jid: room });
        const answers = { 'muc#roomconfig_membersonly': [${s(membersOnly ? '1' : '0')}], 'muc#roomconfig_whois': [${s(whois)}], 'muc#roomconfig_persistentroom': ['1'] };
        // As state/room-config.ts configSubmit: every field but the fixed ones, the answers over the server's values.
        const fields = (form.fields || []).filter((f) => f.var && f.type !== 'fixed').map((f) => {
            const type = f.type || 'text-single';
            let value = type === 'hidden' ? [...(f.value || [])] : [...(answers[f.var] || f.value || [])];
            if (type === 'boolean') value = [value[0] === '1' || value[0] === 'true' ? '1' : '0'];
            else if (!['list-multi', 'jid-multi', 'text-multi'].includes(type)) value = value.length ? [value[0]] : [];
            return { var: f.var, type, value };
        });
        await b.request('muc', 'set_config', { acc, jid: room, form: { type: 'submit', fields } });
        await b.request('bookmarks', 'item', { acc, jid: room, name: ${s(local)}, nick: 'juliet', autojoin: 1 }).catch(() => undefined);
        await __store().openChat(room, acc);
        return room;`;

    const ROOM = `megolm-mo-${Date.now() % 100000}@${MUC}`;
    await step('members-only non-anonymous room: made, romeo joined', ON, async () => {
        await jul.page(makeRoom(ROOM.split('@')[0], { membersOnly: true, whois: 'anyone' }), 60_000);
        await jul.page(`const b = __store().backend;
            await b.request('muc', 'affiliation', { acc: ${s(J)}, jid: ${s(ROOM)}, target: ${s(R)}, affiliation: 'member' });
            b.notify('muc', 'invite', { acc: ${s(J)}, jid: ${s(ROOM)}, to: ${s(R)} }); return 1;`);
        await rom.page(`await __store().backend.request('muc', 'join', { acc: ${s(R)}, jid: ${s(ROOM)}, nick: 'romeo' }); return 1;`, 70_000);
        return ROOM;
    });

    await step('room: padlock offers Megolm, both turn it on (<State>)', ['members-only non-anonymous room: made, romeo joined'], async () => {
        // Opened anew after romeo joined (the padlock's offer is read again on opening).
        const r = await jul.page(`await __store().openChat(${s(R)}, ${s(J)}); await new Promise((r) => setTimeout(r, 500)); await __store().openChat(${s(ROOM)}, ${s(J)});
            const st = await __until(async () => { const st = await __store().backend.request('matrix', 'state', { acc: ${s(J)}, jid: ${s(ROOM)} }).catch((e) => ({ err: String(e) }));
                return st && !st.err && st.can_encrypt ? st : null; }, 60000, 'can_encrypt for the room');
            await __until(() => __mx().peek(${s(J)}, ${s(ROOM)}).canEncrypt, 30000, 'the view knows');
            const items = __items(await __selector());
            const it = window.__menus[window.__menus.length - 1].items.filter(Boolean).find((i) => i.label === 'Megolm');
            if (!it || it.disabled) throw new Error('no Megolm item in the room: ' + JSON.stringify(items));
            it.run();
            await __until(() => __mx().isMatrix(${s(J)}, ${s(ROOM)}), 60000, 'the room <State> encrypted');
            return JSON.stringify({ reason: st.reason, items });`, 120_000);
        await jul.page(`__store().send('room hello over megolm'); return 1;`);
        await rom.page(`await __store().openChat(${s(ROOM)}, ${s(R)});
            await __until(() => __mx().isMatrix(${s(R)}, ${s(ROOM)}), 60000, "romeo's room <State> encrypted"); return 1;`, 70_000);
        return r;
    });

    await step('room: both send and read (Megolm)', ['room: padlock offers Megolm, both turn it on (<State>)'], async () => {
        const got = await rom.page(`const m = await __until(() => __msgs().find((m) => !m.out && m.body === 'room hello over megolm'), 60000, () => 'messages: ' + JSON.stringify(__msgs().slice(-5)));
            if (m.enc !== 'matrix') throw new Error('encryption ' + m.enc); __store().send('room reply from romeo'); return JSON.stringify(m);`, 70_000);
        const back = await jul.page(`const m = await __until(() => __msgs().find((m) => !m.out && m.body === 'room reply from romeo'), 60000, () => 'messages: ' + JSON.stringify(__msgs().slice(-5)));
            if (m.enc !== 'matrix') throw new Error('encryption ' + m.enc); return JSON.stringify(m);`, 70_000);
        return got + ' / ' + back;
    });

    await step('room: file juliet -> romeo, romeo opens it (Megolm)', ['room: both send and read (Megolm)'], async () =>
        fileOver(jul, rom, textFile('orchard-plan.txt', 'room file over megolm ' + 'z'.repeat(5000)), 'orchard-plan.txt'));

    // Refusals: matrix state's reason and set_encrypted's refusal text; the padlock offers no Megolm item.
    const refusal = async (jid, expect) =>
        JSON.parse(
            await jul.page(`await __store().openChat(${s(jid)}, ${s(J)});
                const st = await __until(async () => { const st = await __store().backend.request('matrix', 'state', { acc: ${s(J)}, jid: ${s(jid)} }).catch((e) => ({ err: String(e) }));
                    return st && (st.err || st.reason) ? st : null; }, 30000, 'matrix state');
                await __until(() => __mx().peek(${s(J)}, ${s(jid)}).known || st.err, 20000, 'the view knows');
                const pad = await __padMenu();
                const items = pad.items;
                const mev = window.__mev.length;
                const refused = await __store().backend.request('matrix', 'set_encrypted', { acc: ${s(J)}, jid: ${s(jid)} }).then((v) => 'accepted: ' + JSON.stringify(v), (e) => String(e?.message ?? e));
                // An accepted call may still be refused afterwards (an error event), or turn the chat on (<State>): 15 s to see which.
                let after = '';
                if (refused.startsWith('accepted')) {
                    await new Promise((r) => setTimeout(r, 15000));
                    const st2 = await __store().backend.request('matrix', 'state', { acc: ${s(J)}, jid: ${s(jid)} }).catch((e) => ({ err: String(e) }));
                    after = JSON.stringify({ encrypted: st2.encrypted, reason: st2.reason, events: window.__mev.slice(mev), toasts: window.__toasts.slice(-3) });
                }
                return JSON.stringify({ reason: st.reason ?? '', err: st.err ?? '', can_encrypt: st.can_encrypt, megolmItem: items.some((i) => i.label === 'Megolm'), how: pad.how, items, refused, after, expect: ${s(expect)} });`, 70_000),
        );
    const judge = (v) => {
        if (v.reason !== v.expect) throw new Error('reason ' + s(v.reason) + ', expected ' + v.expect + ': ' + s(v));
        if (v.megolmItem) throw new Error('the padlock still offers Megolm: ' + s(v));
        const pad = `padlock ${v.how}: ${v.items.map((i) => i.label + (i.subtitle ? ' (' + i.subtitle + ')' : '')).join('/') || 'no menu'}`;
        if (v.refused.startsWith('accepted')) {
            const a = JSON.parse(v.after || '{}');
            if (a.encrypted) throw new Error('set_encrypted accepted and the chat turned Megolm: ' + s(v));
            return `reason ${v.reason}; ${pad}; set_encrypted ACCEPTED (answer ""), chat not Megolm 15 s later; after: ${v.after}`;
        }
        return `reason ${v.reason}; ${pad}; set_encrypted refused: ${v.refused}`;
    };
    await step('refusal: contact with no devices (test@)', ['app up, signed in (both)'], async () => {
        await jul.page(`__store().backend.notify('roster', 'add', { acc: ${s(J)}, jid: ${s(T)}, name: 'Test' }); return 1;`);
        return judge(await refusal(T, 'no_devices'));
    });
    const ANON = `megolm-anon-${Date.now() % 100000}@${MUC}`;
    await step('refusal: anonymous (members-only, semi-anonymous) room', ['app up, signed in (both)'], async () => {
        await jul.page(makeRoom(ANON.split('@')[0], { membersOnly: true, whois: 'moderators' }), 60_000);
        return judge(await refusal(ANON, 'anonymous_room'));
    });
    const OPEN = `megolm-open-${Date.now() % 100000}@${MUC}`;
    await step('refusal: open (not members-only) room', ['app up, signed in (both)'], async () => {
        await jul.page(makeRoom(OPEN.split('@')[0], { membersOnly: false, whois: 'anyone' }), 60_000);
        return judge(await refusal(OPEN, 'open_room'));
    });

    for (const p of both) {
        await p.shot('end').catch(() => undefined);
        await p.dumpLog().catch((e) => appendFile(log, `[${p.who}] log read failed: ${e}\n`));
    }
} catch (err) {
    result('harness', 'FAIL', String(err?.stack ?? err).slice(0, 2000));
} finally {
    for (const c of children) c.kill('SIGKILL');
    await rm(profile, { recursive: true, force: true }).catch(() => undefined);
}
await writeFile(join(state, 'results.json'), JSON.stringify(results, null, 1));
console.log('\nSUMMARY');
for (const r of results) console.log(`${r.status.padEnd(4)} ${r.step}`);
if (results.some((r) => r.status === 'FAIL')) exitCode = 1;
process.exit(exitCode);
