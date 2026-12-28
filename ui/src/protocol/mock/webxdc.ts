import type { JsonValue } from '../frames.js';
import type { Message } from '../model.js';
import { attachment, media, nowUs } from './fixtures.js';
import { mockHandler, type MockContext } from './handlers.js';
import { DEMO_ICON, HOSTILE_WAYS, demoEntries, demoFile, hostileApp, type HostileWay } from './webxdc-demo.js';

/*
 * libtacky's `webxdc` module as the mock plays it: each instance's updates
 * numbered as they are filed, `<Update>` for every one (ours included),
 * `describe` and `file` answering the mock's own app (webxdc-demo.ts) for
 * any instance, `inspect` likewise, `send_app` a row of ours with a fresh
 * thread. `mock webxdc` puts the Counter in a chat with three presses
 * already made (Pavel's twice, ours once), for the tests and the smoke;
 * `{app: {name, icon, files}}` puts another app there instead, no presses;
 * `{hostile: way}` the hostile app trying that way out (webxdc-demo.ts).
 */

interface Update {
    serial: number;
    timestamp: number;
    sender: string;
    is_own: boolean;
    payload: string;
    info: string;
    href: string;
    document: string;
    summary: string;
    app_id: string;
}

function instances(ctx: MockContext): Map<string, Update[]> {
    let all = ctx.state.get('webxdc') as Map<string, Update[]> | undefined;
    if (!all) {
        all = new Map();
        ctx.state.set('webxdc', all);
    }
    return all;
}

const str = (v: JsonValue | undefined) => (typeof v === 'string' ? v : '');
const chatOf = (jid: string) => jid.replace(/\?join$/, '');

function updatesOf(ctx: MockContext, jid: string, appId: string): Update[] {
    const all = instances(ctx);
    const key = `${chatOf(jid)}\n${appId}`;
    let list = all.get(key);
    if (!list) {
        list = [];
        all.set(key, list);
    }
    return list;
}

function file(ctx: MockContext, jid: string, appId: string, u: Omit<Update, 'serial' | 'timestamp' | 'app_id' | 'href'> & { href?: string; notify?: string; timestamp?: number }, who: Sent = {}): Update {
    const list = updatesOf(ctx, jid, appId);
    const { notify = '', ...said } = u;
    const row: Update = { href: '', timestamp: nowUs(), ...said, serial: list.length + 1, app_id: appId };
    list.push(row);
    ctx.emit('webxdc', 'Update', { acc: ctx.acc, jid, app_id: appId, serial: row.serial });
    if (row.info) infoRow(ctx, jid, appId, row, who);
    if (notify && !row.is_own) notifyUs(ctx, jid, appId, row, notify);
    return row;
}

/** Who sent an update into a room, and whether an archive brought it: its line is then a row like any, told as no `<New>`. */
interface Sent {
    nick?: string;
    occupant_id?: string;
    archived?: boolean;
}

/**
 * An update's info as a line of the chat: libtacky's notice row
 * `webxdc_info`, from nobody, its content naming who sent the update; none
 * where the chat has no such app.
 */
function infoRow(ctx: MockContext, jid: string, appId: string, u: Update, who: Sent): void {
    if (!(ctx.history[jid] ?? []).some((m) => m.thread === appId)) return;
    const room = isRoom(ctx, jid);
    const row = {
        id: `mock-info-${appId}-${u.serial}`,
        timestamp: u.timestamp,
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        from_jid: '',
        content: {
            type: 'webxdc_info',
            app_id: appId,
            body: u.info,
            href: u.href,
            own: u.is_own,
            jid: room ? '' : u.is_own ? ctx.acc : jid,
            nick: room ? (who.nick ?? (u.is_own ? 'ann' : 'Pavel')) : '',
            occupant_id: room ? (who.occupant_id ?? '') : '',
        },
    } as Message;
    (ctx.history[jid] ??= []).push(row);
    ctx.history[jid]!.sort((a, b) => a.timestamp - b.timestamp);
    if (!who.archived) ctx.emit('message', 'New', { acc: ctx.acc, jid, message: row as unknown as JsonValue });
}

/** An update's `notify`: the text for our selfAddr (a mention in a room), else everybody's (`*`), as an ordinary `notify <Notify>`. */
function notifyUs(ctx: MockContext, jid: string, appId: string, u: Update, notify: string): void {
    const texts = JSON.parse(notify) as Record<string, string>;
    const mine = texts[isRoom(ctx, jid) ? 'occ-ann-0001' : `xmpp:${ctx.acc}`];
    const body = mine || texts['*'];
    if (body) ctx.emit('notify', 'Notify', { acc: ctx.acc, jid, nick: 'Pavel', body, timestamp: u.timestamp, unread: 0, mention: !!mine && isRoom(ctx, jid), app_id: appId });
}

/**
 * Another app than the Counter, for trying a real one in `make dev` or a
 * smoke (`mock webxdc {app: {name, icon, files}}`, its files as base64 by
 * name, read out of the archive by whoever calls: the mock reads no zip).
 */
interface OtherApp {
    name: string;
    icon: string;
    files: Record<string, string>;
}

function others(ctx: MockContext): Map<string, OtherApp> {
    let all = ctx.state.get('webxdc-apps') as Map<string, OtherApp> | undefined;
    if (!all) {
        all = new Map();
        ctx.state.set('webxdc-apps', all);
    }
    return all;
}

const isRoom = (ctx: MockContext, jid: string) => jid.endsWith('?join') || ctx.chats.some((c) => c.jid === chatOf(jid) && c.room);

function describe(ctx: MockContext, jid: string, appId: string): JsonValue {
    const list = appId ? updatesOf(ctx, jid, appId) : [];
    let document = '';
    let summary = '';
    for (const u of list) {
        if (u.document) document = u.document;
        if (u.summary) summary = u.summary;
    }
    const other = others(ctx).get(appId);
    const files = other ? Object.entries(other.files).map(([name, b64]) => ({ name, size: Math.floor((b64.length * 3) / 4) })) : demoEntries();
    return {
        name: other ? other.name : 'Counter',
        source_code_url: other ? '' : 'https://example.org/counter',
        icon: other ? other.icon : DEMO_ICON,
        icon_mime: 'image/png',
        files,
        size: files.reduce((n, f) => n + f.size, 0),
        self_addr: isRoom(ctx, jid) ? 'occ-ann-0001' : `xmpp:${ctx.acc}`,
        self_name: 'ann',
        document,
        summary,
        max_serial: list.length,
    };
}

mockHandler('webxdc.describe', (args, ctx) => describe(ctx, str(args.jid), str(args.app_id)));

mockHandler('webxdc.inspect', (_args, ctx) => {
    const d = describe(ctx, '', '') as Record<string, JsonValue>;
    return { name: d.name!, source_code_url: d.source_code_url!, icon: d.icon!, icon_mime: d.icon_mime!, files: d.files!, size: d.size! };
});

mockHandler('webxdc.file', (args, ctx) => {
    const other = others(ctx).get(str(args.app_id));
    const data = other ? (other.files[str(args.name)] ?? null) : demoFile(str(args.name));
    if (data === null) throw new Error(`WEBXDC NO_FILE ${str(args.name)}`);
    return data;
});

mockHandler('webxdc.updates', (args, ctx) => {
    const since = typeof args.since === 'number' ? args.since : 0;
    return updatesOf(ctx, str(args.jid), str(args.app_id)).filter((u) => u.serial > since) as unknown as JsonValue;
});

mockHandler('webxdc.send_update', (args, ctx) => {
    const jid = str(args.jid);
    if ((str(args.payload) || '').length > 128_000) throw new Error('WEBXDC TOO_LARGE');
    // As libtacky, which sends nothing of an update with either wrong.
    if (/^\/|[\s\\]|^[^?#]*(:|\.\.)/.test(str(args.href)) || str(args.href).length > 2048) throw new Error('webxdc send_update: the href is no place inside the app');
    if (args.notify && (str(args.notify).length > 16_384 || !str(args.notify).startsWith('{'))) throw new Error('webxdc send_update: the notify is no JSON object of address and text');
    file(ctx, jid, str(args.app_id), {
        sender: `xmpp:${ctx.acc}`,
        is_own: true,
        payload: str(args.payload),
        info: str(args.info),
        href: str(args.href),
        document: str(args.document),
        summary: str(args.summary),
    });
    return `mock-update-${Date.now()}`;
});

mockHandler('webxdc.send_realtime', (args, ctx) => {
    // The mock's peer echoes realtime data back, as if a second device of Pavel's had joined.
    const jid = str(args.jid);
    const data = str(args.data);
    ctx.later(() => ctx.emit('webxdc', 'Realtime', { acc: ctx.acc, jid, app_id: str(args.app_id), from: 'pavel@another.im', data }), 50);
    return `mock-rt-${Date.now()}`;
});

/** `mock webxdc_update {jid, app_id, info?, href?, notify?, timestamp?, nick?, occupant_id?, archived?}`: an update of the peer's, `archived` one an archive brought. */
mockHandler('mock.webxdc_update', (args, ctx) => {
    const jid = str(args.jid);
    file(ctx, jid, str(args.app_id), { sender: `xmpp:${jid}`, is_own: false, payload: 'null', info: str(args.info), href: str(args.href), document: '', summary: '', notify: str(args.notify), ...(typeof args.timestamp === 'number' ? { timestamp: args.timestamp } : {}) }, {
        ...(args.nick ? { nick: str(args.nick) } : {}),
        ...(args.occupant_id ? { occupant_id: str(args.occupant_id) } : {}),
        archived: args.archived === true,
    });
    return true;
});

let appSerial = 0;

/**
 * Where the mock's app is fetched from when Save app asks for its bytes:
 * a file the page's own server has (its favicon; the mock reads no
 * archive, `describe` and `inspect` answer the Counter whatever the
 * bytes), with the instance in the query so each app is its own url.
 */
function appUrl(appId: string): string {
    const base = typeof location === 'undefined' ? 'http://localhost/' : location.href;
    return new URL(`favicon.ico?xdc=${encodeURIComponent(appId)}`, base).toString();
}

/** An app message in `jid`: ours or the peer's, here (downloaded) or not yet. */
function appRow(ctx: MockContext, jid: string, appId: string, over: Partial<Message> & { here?: boolean }): Message {
    const { here, ...rest } = over;
    const row: Message = {
        timestamp: nowUs(),
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        from_jid: jid,
        thread: appId,
        content: media('', [
            attachment({
                url: appUrl(appId),
                name: 'counter.xdc',
                mime: 'application/webxdc+zip',
                size: 2_431,
                ...(here ? { downloaded: true } : {}),
            }),
        ]),
        ...rest,
    };
    (ctx.history[jid] ??= []).push(row);
    ctx.emit('message', 'New', { acc: ctx.acc, jid, message: row as unknown as JsonValue });
    return row;
}

mockHandler('webxdc.send_app', (args, ctx) => {
    const jid = str(args.jid);
    const appId = `mock-app-${++appSerial}-${Date.now().toString(36)}`;
    appRow(ctx, jid, appId, { is_outgoing: true, from_jid: ctx.acc, server_status: 'pending', here: true });
    return appId;
});

/**
 * `mock webxdc {jid?, here?}`: the Counter in a chat (Pavel's by default),
 * sent by the peer, with three presses filed; `here: false` leaves it to be
 * downloaded first. Answers the app id.
 */
mockHandler('mock.webxdc', (args, ctx) => {
    const jid = str(args.jid) || 'pavel@another.im';
    const here = args.here !== false;
    const appId = str(args.app_id) || `mock-counter-${++appSerial}`;
    const way = str(args.hostile) as HostileWay;
    const app = (HOSTILE_WAYS as readonly string[]).includes(way) ? (hostileApp(way) as unknown as JsonValue) : args.app;
    if (app && typeof app === 'object' && !Array.isArray(app)) {
        const a = app as Record<string, JsonValue>;
        const files: Record<string, string> = {};
        if (a.files && typeof a.files === 'object' && !Array.isArray(a.files)) {
            for (const [k, v] of Object.entries(a.files)) if (typeof v === 'string') files[k] = v;
        }
        others(ctx).set(appId, { name: str(a.name), icon: str(a.icon), files });
        appRow(ctx, jid, appId, { nick: 'Pavel', here });
        return appId;
    }
    appRow(ctx, jid, appId, { nick: 'Pavel', here });
    const press = (name: string, own: boolean, n: number) =>
        file(ctx, jid, appId, {
            sender: own ? `xmpp:${ctx.acc}` : `xmpp:${jid}`,
            is_own: own,
            payload: JSON.stringify({ add: 1, name }),
            info: `${name} counted to ${n}`,
            document: 'Counter',
            summary: `Count: ${n}`,
        });
    press('Pavel', false, 1);
    press('Pavel', false, 2);
    press('ann', true, 3);
    return appId;
});
