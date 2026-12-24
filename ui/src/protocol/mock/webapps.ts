import type { JsonValue } from '../frames.js';
import type { ChatEntry, Message } from '../model.js';
import { nowUs } from './fixtures.js';
import { mockHandler, type MockContext } from './handlers.js';
import { setTelegramLinked, telegramLinked } from './people.js';

/*
 * A gateway bot's web apps as the mock plays them (docs/webapps.md): `mock
 * webapps` puts the bot "Demo Shop" in the chat list -- a bot behind the
 * Telegram gateway (`bot`, `mtproto_capable`) -- with a message whose
 * inline keyboard has a web-app button ("Open shop") beside a plain one,
 * and whose reply keyboard has a web-app reply ("Order"); the bot's own
 * menu app and main app answer `mtproto webapp_list`.
 *
 * `mtproto webapp_open` answers the mock's demo mini app
 * (ui/test/fixtures/mock-miniapp.html, served by `make dev`'s Vite and by
 * the smoke's server at /mock-miniapp.html) on the page server's OTHER
 * loopback name -- localhost for 127.0.0.1 and back -- so the app's frame is
 * an origin of its own, as a real bot's https site is. `keep` 60, and
 * `data` true for the reply keyboard's app alone. `webapp_send_data` files
 * the data as a message of ours, as the gateway's answer would show it.
 *
 * As libtacky has it, a contact's web apps exist only behind a gateway the
 * account is registered with: the bot is a contact of the mock's Telegram
 * gateway, and once that is unlinked its buttons carry no app marks and
 * `webapp_list` / `webapp_open` refuse. `mock webappsGateway {linked}`
 * links or unlinks it and, as libtacky does when a gateway's disco answer
 * comes late or changes, re-sends the bot's rows as `message <Edited>`
 * with their marks put on or taken away.
 */

export const DEMO_BOT = 'demoshop_bot@telegram.example.org';

/** What the mock was asked, for the tests and the smoke: opens, keeps, data. */
interface WebAppsState {
    opens: Array<{ ref: string; kind: string; theme: string }>;
    keeps: number;
    data: string[];
    lists: number;
}

function state(ctx: MockContext): WebAppsState {
    let s = ctx.state.get('webapps') as WebAppsState | undefined;
    if (!s) {
        s = { opens: [], keeps: 0, data: [], lists: 0 };
        ctx.state.set('webapps', s);
    }
    return s;
}

const str = (v: JsonValue | undefined) => (typeof v === 'string' ? v : '');

/** The demo app's address on the page server's other loopback name, the login in the fragment as Telegram puts it. */
function demoUrl(what: string): string {
    const page = typeof location === 'undefined' ? new URL('http://127.0.0.1:8000/') : new URL(location.href);
    const host = page.hostname === 'localhost' ? '127.0.0.1' : 'localhost';
    const data = new URLSearchParams({ query_id: 'MOCK', user: JSON.stringify({ id: 1, first_name: 'Ann' }), auth_date: '1765500000', hash: 'f'.repeat(64) }).toString();
    const frag = new URLSearchParams({ tgWebAppVersion: '7.0', tgWebAppPlatform: 'web' }).toString();
    return `http://${host}:${page.port || '80'}/mock-miniapp.html?app=${encodeURIComponent(what)}#tgWebAppData=${encodeURIComponent(data)}&${frag}`;
}

function botRow(): ChatEntry {
    return {
        jid: DEMO_BOT,
        name: 'Demo Shop',
        source: 'roster',
        subscription: 'both',
        groupchat: false,
        autojoin: false,
        last_activity: nowUs(),
        unread: 0,
        unread_mentions: 0,
        approved: true,
        groups: [],
        pinned: 0,
        callable: false,
        bot: true,
        mtproto_capable: true,
    } as ChatEntry;
}

/** A button's web-app mark, only while the bot's gateway is one the account is registered with. */
function appMark(ctx: MockContext, ref: string): { app?: boolean; app_ref?: string } {
    return telegramLinked(ctx) ? { app: true, app_ref: ref } : {};
}

mockHandler('mock.webapps', (_args, ctx) => {
    if (!ctx.chats.some((c) => c.jid === DEMO_BOT)) {
        const row = botRow();
        ctx.chats.push(row);
        ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: row as unknown as JsonValue });
    }
    const msg: Message = {
        timestamp: nowUs(),
        is_outgoing: false,
        from_jid: DEMO_BOT,
        id: `mock-webapps-${Date.now().toString(36)}`,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: { type: 'text', body: 'Welcome to the Demo Shop.' },
        actions: [{ id: 'shop', label: 'Open shop', ...appMark(ctx, 'ref-inline-shop') }, { id: 'help', label: 'Help' }],
        responses: [
            { label: 'Order', value: 'Order', ...appMark(ctx, 'ref-keyboard-order') },
            { label: 'Prices', value: 'Prices' },
        ],
    } as Message;
    (ctx.history[DEMO_BOT] ??= []).push(msg);
    ctx.emit('message', 'New', { acc: ctx.acc, jid: DEMO_BOT, message: msg as unknown as JsonValue });
    return DEMO_BOT;
});

/** The marks of a Demo Shop row as the gateway's state has them now. */
function remark(ctx: MockContext, m: Message): Message {
    const strip = <T extends { app?: boolean; app_ref?: string }>(b: T): T => {
        const { app: _a, app_ref: _r, ...rest } = b;
        return rest as T;
    };
    const ref = (b: { app_ref?: string }, fallback: string) => b.app_ref || fallback;
    return {
        ...m,
        ...(m.actions ? { actions: m.actions.map((a) => (a.id === 'shop' ? { ...strip(a), ...appMark(ctx, ref(a, 'ref-inline-shop')) } : a)) } : {}),
        ...(m.responses ? { responses: m.responses.map((r) => (r.value === 'Order' ? { ...strip(r), ...appMark(ctx, ref(r, 'ref-keyboard-order')) } : r)) } : {}),
    };
}

mockHandler('mock.webappsGateway', (args, ctx) => {
    setTelegramLinked(ctx, !!args.linked);
    const rows = ctx.history[DEMO_BOT] ?? [];
    for (let i = 0; i < rows.length; i++) {
        const m = rows[i]!;
        if (m.is_outgoing || (!m.actions?.length && !m.responses?.length)) continue;
        rows[i] = remark(ctx, m);
        ctx.emit('message', 'Edited', { acc: ctx.acc, jid: DEMO_BOT, message: rows[i] as unknown as JsonValue });
    }
    return null;
});

/** What the mock was asked so far (`mock webappsSeen`). */
mockHandler('mock.webappsSeen', (_args, ctx) => state(ctx) as unknown as JsonValue);

mockHandler('mtproto.webapp_list', (args, ctx) => {
    state(ctx).lists++;
    if (str(args.jid) !== DEMO_BOT || !telegramLinked(ctx)) return [];
    return [
        { kind: 'menu', label: 'Catalogue' },
        { kind: 'main', label: '' },
    ];
});

mockHandler('mtproto.webapp_open', (args, ctx) => {
    const jid = str(args.jid);
    if (jid !== DEMO_BOT || !telegramLinked(ctx)) throw new Error(`not a web app gateway: ${jid}`);
    const ref = str(args.ref);
    const kind = str(args.kind);
    if (ref && !ref.startsWith('ref-')) throw new Error('gone');
    state(ctx).opens.push({ ref, kind, theme: str(args.theme) });
    return {
        url: demoUrl(ref || kind),
        session: `mock-session-${ref || kind}`,
        keep: 60,
        data: ref === 'ref-keyboard-order',
        bridge: 'telegram',
        same_origin: false,
    };
});

mockHandler('mtproto.webapp_keep', (_args, ctx) => {
    state(ctx).keeps++;
    return true;
});

mockHandler('mtproto.webapp_send_data', (args, ctx) => {
    const data = str(args.data);
    state(ctx).data.push(data);
    const msg: Message = {
        timestamp: nowUs(),
        is_outgoing: true,
        from_jid: ctx.acc,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: { type: 'text', body: data },
    } as Message;
    (ctx.history[DEMO_BOT] ??= []).push(msg);
    ctx.emit('message', 'New', { acc: ctx.acc, jid: DEMO_BOT, message: msg as unknown as JsonValue });
    return true;
});
