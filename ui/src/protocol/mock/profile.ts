import type { JsonValue } from '../frames.js';
import type { ChatEntry } from '../model.js';
import { mockHandler, mockStartup, type MockContext } from './handlers.js';
import { nowUs } from './fixtures.js';

/*
 * The profile screen's and the contacts-first gate's corner of the mock: the
 * frames the profile screen writes (`vcard get/set_name/clear_name`, `nick
 * publish`; `avatar publish` is the accounts mock's), and a stranger to meet
 * the gate. The broker is not the backend, so it is not here: `make dev`
 * signs in through `mock/sso-broker.ts`, which the Vite server answers.
 */

interface OwnCard {
    fn: string;
    given: string;
    family: string;
    nickname: string;
}

function card(ctx: MockContext): OwnCard | undefined {
    return ctx.state.get(`vcard:${ctx.acc}`) as OwnCard | undefined;
}

/** The account's own vCard, `{fetched, fn, ...}` as vcard.tcl's `get` answers. */
mockHandler('vcard.get', (_args, ctx) => {
    const c = card(ctx);
    return { fetched: true, fn: c?.fn ?? '', given: c?.given ?? '', family: c?.family ?? '', nickname: c?.nickname ?? '' };
});

mockHandler('vcard.set_name', (args, ctx) => {
    ctx.state.set(`vcard:${ctx.acc}`, {
        fn: String(args.fn ?? ''),
        given: String(args.given ?? ''),
        family: String(args.family ?? ''),
        nickname: String(args.nickname ?? ''),
    });
    return {};
});

mockHandler('vcard.clear_name', (_args, ctx) => {
    ctx.state.delete(`vcard:${ctx.acc}`);
    return {};
});

/** The XEP-0172 nick, where `nick get` (the switch) reads it back. */
mockHandler('nick.publish', (args, ctx) => {
    ctx.state.set(`nick:${ctx.acc}`, String(args.nick ?? ''));
    ctx.later(() => ctx.emit('nick', 'Changed', { acc: ctx.acc, jid: ctx.acc }), 10);
    return null;
});

/**
 * Contacts' XEP-0172 nicks as their PEP nodes hold them: `nick fetch` reads
 * one into the cache `nick get` answers from, as nick.tcl does. Pavel goes
 * by Pasha; the rest publish none.
 */
const PEP_NICKS: Record<string, string> = { 'pavel@another.im': 'Pasha' };

mockHandler('nick.fetch', (args, ctx) => {
    const jid = String(args.jid ?? '');
    const nick = PEP_NICKS[jid] ?? '';
    if (nick) ctx.state.set(`nick:${jid}`, nick);
    return nick;
});

/**
 * Someone with history and no roster item: what a directory hit or an
 * invitation link leaves, and what the gate stands in front of. The roster
 * mock's `add` asks and, two seconds later, is granted.
 */
function addStranger(ctx: MockContext, jid = 'kadri.kask@another.im', name = 'Kadri Kask'): ChatEntry {
    const had = ctx.chats.find((c) => c.jid === jid);
    if (had) return had;
    const chat: ChatEntry = {
        jid,
        // The name their own message carried (libtacky 1.1.3): nobody
        // vouched for it, so the app shows the address beside it.
        name,
        name_source: 'carried',
        source: 'free',
        subscription: 'none',
        groupchat: false,
        autojoin: false,
        last_activity: nowUs() - 2 * 24 * 3600 * 1_000_000,
        unread: 0,
        unread_mentions: 0,
        approved: false,
        groups: [],
    };
    ctx.chats.push(chat);
    ctx.emit('chatlist', 'Item', { acc: ctx.acc, item: chat as unknown as JsonValue });
    return chat;
}

/**
 * For the smoke test and the console: `anotherim.backend.notify('mock',
 * 'stranger', {})`; `{ jid, name }` brings another one, e.g. a Telegram user
 * calling themselves after a contact.
 */
mockHandler('mock.stranger', (args, ctx) => {
    const jid = typeof args.jid === 'string' && args.jid ? args.jid : undefined;
    const name = typeof args.name === 'string' && args.name ? args.name : undefined;
    addStranger(ctx, jid, name);
    return null;
});

// A built page (the smoke test's) asks for the stranger, so the screens keep
// their three rows; `make dev` has nothing extra either.
mockStartup(() => undefined);
